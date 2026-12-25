import Darwin
import Foundation

// Huskyline Mail: the only program that gets macOS' "Full Disk Access", so that Tern does not need it. Everything it does is on
// this page: it copies the mail files of the last 30 days from Apple's Mail into one private folder and ends. It takes no
// orders. No argument, setting or name from outside changes what it reads, it follows no links, and it never goes online.

let files = FileManager.default
// From the system's list of users and not from the environment, which whoever starts this could set.
guard let user = getpwuid(getuid()), let homePath = user.pointee.pw_dir else { exit(1) }
let home = URL(fileURLWithPath: String(cString: homePath), isDirectory: true)
let mail = home.appendingPathComponent("Library/Mail", isDirectory: true)
let target = home.appendingPathComponent(".local/state/huskyline/mail-copy", isDirectory: true)
let since = Date().addingTimeInterval(-30 * 86_400)
let most = 20_000
let leftOut = ["junk", "spam", "trash", "deleted", "bin", "draft", "outbox", "papierkorb", "entw", "corbeille", "brouillon", "papelera", "borrador", "cestino", "bozze"]

func say(_ text: String) {
  try? text.write(to: target.appendingPathComponent("result.txt"), atomically: true, encoding: .utf8)
}

try? files.removeItem(at: target)
do { try files.createDirectory(at: target, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]) } catch { exit(1) }
do { _ = try files.contentsOfDirectory(atPath: mail.path) } catch { say("closed"); exit(0) }

let wanted: [URLResourceKey] = [.contentModificationDateKey, .isRegularFileKey, .isSymbolicLinkKey]
var copied = 0
if let all = files.enumerator(at: mail, includingPropertiesForKeys: wanted) {
  for case let file as URL in all {
    if copied == most { break }
    if file.pathExtension == "mbox", leftOut.contains(where: { file.lastPathComponent.lowercased().hasPrefix($0) }) { all.skipDescendants(); continue }
    guard file.pathExtension == "emlx", let about = try? file.resourceValues(forKeys: Set(wanted)), about.isRegularFile == true, about.isSymbolicLink != true,
      let saved = about.contentModificationDate, saved >= since else { continue }
    let place = target.appendingPathComponent(String(file.path.dropFirst(mail.path.count + 1)))
    try? files.createDirectory(at: place.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    if (try? files.copyItem(at: file, to: place)) != nil { copied += 1 }
  }
}
say("copied \(copied)")
