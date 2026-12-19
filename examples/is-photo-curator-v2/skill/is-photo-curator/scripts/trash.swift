import Foundation

guard CommandLine.arguments.count == 2 else {
    fputs("usage: trash <path>\n", stderr)
    exit(2)
}

let targetPath = CommandLine.arguments[1]
let url = URL(fileURLWithPath: targetPath)
let fm = FileManager.default

do {
    let values = try url.resourceValues(forKeys: [.isSymbolicLinkKey, .isRegularFileKey])
    if values.isSymbolicLink == true {
        fputs("Refusing to trash symlink\n", stderr)
        exit(3)
    }
    if values.isRegularFile != true {
        fputs("Target is not a regular file\n", stderr)
        exit(4)
    }
    var resulting: NSURL?
    try fm.trashItem(at: url, resultingItemURL: &resulting)
    let payload: [String: Any] = [
        "trashed": true,
        "resulting": resulting?.path ?? ""
    ]
    let json = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
    print(String(decoding: json, as: UTF8.self))
} catch {
    fputs("\(error.localizedDescription)\n", stderr)
    exit(1)
}
