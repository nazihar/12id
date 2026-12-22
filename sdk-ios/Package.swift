// swift-tools-version: 5.7
import PackageDescription

let package = Package(
    name: "holder-sdk-ios",
    platforms: [.iOS(.v15)],
    products: [
        // Dynamic: the form customers get, with the framework and the native libraries inside.
        .library(name: "OneTwoIdSDK", type: .dynamic, targets: ["OneTwoIdSDK"])
    ],
    dependencies: [
        .package(url: "https://github.com/bhsw/concurrent-ws", exact: "0.5.0"),
        .package(url: "https://github.com/JohnSundell/CollectionConcurrencyKit", exact: "0.2.0"),
        .package(url: "https://github.com/groue/Semaphore", exact: "0.0.8"),
        .package(url: "https://github.com/beatt83/peerdid-swift", exact: "3.0.0"),
        // Of peerdid-swift, which accepts versions it does not compile with. An app's build does not read our Package.resolved.
        .package(url: "https://github.com/beatt83/didcore-swift.git", exact: "2.0.0"),
        .package(url: "https://github.com/swift-libp2p/swift-bases.git", exact: "0.0.3"),
        .package(url: "https://github.com/swift-libp2p/swift-multibase.git", exact: "0.0.2")
    ],
    targets: [
        .target(
            name: "OneTwoIdSDK",
            dependencies: ["AriesFramework", "Semaphore"],
            resources: [.copy("PrivacyInfo.xcprivacy")]),
        .testTarget(
            name: "OneTwoIdSDKTests",
            dependencies: [
                "OneTwoIdSDK",
                "AriesFramework",
                "Anoncreds"
            ],
            resources: [.copy("Resources/genesis")]),
        .target(
            name: "AriesFramework",
            dependencies: [
                "Anoncreds",
                "Askar",
                "IndyVdr",
                .product(name: "WebSockets", package: "concurrent-ws"),
                .product(name: "PeerDID", package: "peerdid-swift"),
                "CollectionConcurrencyKit",
                "Semaphore"
            ]),
        .testTarget(
            name: "AriesFrameworkTests",
            dependencies: [
                "AriesFramework",
                "Anoncreds"
            ],
            resources: [.copy("resources/local-genesis.txn")]),
        // The native libraries and their generated bindings. `native/build.sh` makes `native/out`.
        .target(name: "Anoncreds", dependencies: ["anoncreds_uniffiFFI"], path: "native/bindings/Anoncreds"),
        .target(name: "Askar", dependencies: ["askar_uniffiFFI"], path: "native/bindings/Askar"),
        .target(name: "IndyVdr", dependencies: ["indy_vdr_uniffiFFI"], path: "native/bindings/IndyVdr"),
        .binaryTarget(name: "anoncreds_uniffiFFI", path: "native/out/anoncreds_uniffiFFI.xcframework"),
        .binaryTarget(name: "askar_uniffiFFI", path: "native/out/askar_uniffiFFI.xcframework"),
        .binaryTarget(name: "indy_vdr_uniffiFFI", path: "native/out/indy_vdr_uniffiFFI.xcframework")
    ]
)
