// Locks a text to a key inside this Mac's Secure Enclave that works only after Touch ID or the Mac's password, at every
// use. The Keychain alone cannot promise that: after "Always Allow" it never asks again. JSON comes in through stdin, as
// arguments can be seen by every program. Exit 3 means nobody approved.
import CryptoKit
import Foundation
import LocalAuthentication

struct Locked: Codable { var key: Data, start: Data, text: Data }
struct Ask: Codable { var op: String, text: String?, locked: Locked?, reason: String? }

let suite = HPKE.Ciphersuite.P256_SHA256_AES_GCM_256
let info = Data("huskyline data login".utf8)

do {
    let ask = try JSONDecoder().decode(Ask.self, from: FileHandle.standardInput.readDataToEndOfFile())
    if ask.op == "lock" {
        let rule = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .userPresence], nil)!
        let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl: rule)
        var sender = try HPKE.Sender(recipientKey: key.publicKey, ciphersuite: suite, info: info)
        let text = try sender.seal(Data(ask.text!.utf8))
        FileHandle.standardOutput.write(try JSONEncoder().encode(Locked(key: key.dataRepresentation, start: sender.encapsulatedKey, text: text)))
    } else {
        let person = LAContext()
        // "probe" is the same as "open" with nobody there, to show that it is refused.
        if ask.op == "probe" { person.interactionNotAllowed = true } else { person.localizedReason = ask.reason! }
        let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: ask.locked!.key, authenticationContext: person)
        var recipient = try HPKE.Recipient(privateKey: key, ciphersuite: suite, info: info, encapsulatedKey: ask.locked!.start)
        FileHandle.standardOutput.write(try recipient.open(ask.locked!.text))
    }
} catch {
    exit((error as NSError).domain == LAError.errorDomain ? 3 : 1)
}
