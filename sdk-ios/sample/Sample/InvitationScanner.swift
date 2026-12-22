import AVFoundation
import SwiftUI

/// Reads one QR code with the camera. The Simulator has no camera: paste the invitation there.
struct InvitationScanner: UIViewControllerRepresentable {
    let onResult: (String) -> Void

    func makeUIViewController(context: Context) -> ScannerViewController {
        return ScannerViewController(onResult: onResult)
    }

    func updateUIViewController(_ controller: ScannerViewController, context: Context) {}
}

final class ScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    private let onResult: (String) -> Void
    private let session = AVCaptureSession()
    private let sessionQueue = DispatchQueue(label: "com.onetwoid.sample.scanner")
    private let hint = UILabel()
    private var preview: AVCaptureVideoPreviewLayer?
    private var isDone = false

    init(onResult: @escaping (String) -> Void) {
        self.onResult = onResult
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        hint.textColor = .white
        hint.textAlignment = .center
        hint.numberOfLines = 0
        hint.frame = view.bounds.insetBy(dx: 24, dy: 24)
        hint.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(hint)
        Task {
            if await AVCaptureDevice.requestAccess(for: .video) {
                start()
            } else {
                hint.text = "Allow the camera in Settings to scan a code."
            }
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview?.frame = view.bounds
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        sessionQueue.async { [session] in session.stopRunning() }
    }

    private func start() {
        let output = AVCaptureMetadataOutput()
        guard let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera),
              session.canAddInput(input), session.canAddOutput(output) else {
            hint.text = "This device has no camera. Paste the invitation instead."
            return
        }
        session.addInput(input)
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]

        let preview = AVCaptureVideoPreviewLayer(session: session)
        preview.videoGravity = .resizeAspectFill
        preview.frame = view.bounds
        view.layer.addSublayer(preview)
        self.preview = preview
        sessionQueue.async { [session] in session.startRunning() }
    }

    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
        guard !isDone, let code = objects.first as? AVMetadataMachineReadableCodeObject, let text = code.stringValue else {
            return
        }
        isDone = true
        onResult(text)
    }
}
