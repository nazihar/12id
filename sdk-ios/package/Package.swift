// swift-tools-version: 5.7
import PackageDescription

/// What a customer's app adds: the prebuilt SDK, nothing else. `build.sh` makes the xcframework.
let package = Package(
    name: "holder-sdk-ios-binary",
    platforms: [.iOS(.v15)],
    products: [
        .library(name: "OneTwoIdSDK", targets: ["OneTwoIdSDK"])
    ],
    targets: [
        .binaryTarget(name: "OneTwoIdSDK", path: "OneTwoIdSDK.xcframework")
    ]
)
