// Signs one approval with a key inside this Mac's Secure Enclave that works only after Touch ID or the Mac's password, each
// time. The sentence on the sheet is made here from what is signed, so the two cannot differ. JSON comes in through stdin.
// Exit 3 means nobody approved, 4 that nobody is at this Mac.
import CoreGraphics
import CryptoKit
import Foundation
import LocalAuthentication

struct Ask: Codable { var op: String, key: Data?, text: String? }
struct Made: Codable { var key: Data, `public`: String }
struct Card: Codable { var project: String, what: String, commit: String?, to: String?, runs: String? }

do {
    let ask = try JSONDecoder().decode(Ask.self, from: FileHandle.standardInput.readDataToEndOfFile())
    if ask.op == "make" {
        let rule = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .userPresence], nil)!
        let key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: rule)
        FileHandle.standardOutput.write(try JSONEncoder().encode(Made(key: key.dataRepresentation, public: key.publicKey.derRepresentation.base64EncodedString())))
    } else {
        let text = Data(ask.text!.utf8)
        let card = try JSONDecoder().decode(Card.self, from: text)
        let person = LAContext()
        // "probe" is the same with nobody there, to show that it is refused.
        if ask.op == "probe" { person.interactionNotAllowed = true } else {
            // His last key or click. From a phone nobody would see the sheet.
            let idle = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: CGEventType(rawValue: ~0)!)
            if idle > 30 { exit(4) }
            let place = card.commit.map { "\nCommit \($0.prefix(8)), to \(card.to == "staging" ? "staging" : "production")." } ?? card.runs.map { "\nRuns: \($0.prefix(200))" } ?? "\nOnce."
            person.localizedReason = "approve for \(card.project):\n\(card.what)\(place)"
        }
        let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: ask.key!, authenticationContext: person)
        FileHandle.standardOutput.write(Data(try key.signature(for: text).derRepresentation.base64EncodedString().utf8))
    }
} catch {
    exit((error as NSError).domain == LAError.errorDomain ? 3 : 1)
}
