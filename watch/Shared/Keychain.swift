import Foundation
import Security

/// Holds the helper device token. Shared with the complication, and readable after first unlock so
/// notification actions and background refreshes work.
enum Keychain {
    private static let service = "t3watch.helper"
    private static let account = "device-token"

    private static var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    /// From the signed build. Empty in unsigned simulator builds, which have no shared group.
    private static var sharedGroup: String? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "T3KeychainGroup") as? String,
              !group.isEmpty, !group.hasPrefix(".") , group.contains(".")
        else { return nil }
        // An unsigned build leaves just the bundle ID, with no team prefix: not a real group.
        let prefix = group.prefix { $0 != "." }
        let isTeamId = prefix.count == 10 && prefix.allSatisfy { $0.isUppercase || $0.isNumber }
        return isTeamId ? group : nil
    }

    private static func add(_ token: String, group: String?) -> OSStatus {
        var item = query
        item[kSecValueData as String] = Data(token.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        if let group { item[kSecAttrAccessGroup as String] = group }
        return SecItemAdd(item as CFDictionary, nil)
    }

    static func read() -> String? {
        var search = query
        search[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(search as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data
        else { return nil }
        return String(data: data, encoding: .utf8)
    }

    @discardableResult
    static func write(_ token: String) -> Bool {
        delete()
        if add(token, group: sharedGroup) == errSecSuccess { return true }
        return add(token, group: nil) == errSecSuccess
    }

    static func delete() {
        SecItemDelete(query as CFDictionary)
    }

    /// Tokens saved before the complication existed live where only the app can read them. Copy
    /// first and remove the old one after, so a failure can't cost the pairing.
    static func moveToSharedGroupIfNeeded() {
        guard let group = sharedGroup, let token = read() else { return }
        var inShared = query
        inShared[kSecAttrAccessGroup as String] = group
        guard SecItemCopyMatching(inShared as CFDictionary, nil) == errSecItemNotFound else { return }
        guard add(token, group: group) == errSecSuccess else { return }
        let prefix = group.prefix { $0 != "." }
        guard let bundleId = Bundle.main.bundleIdentifier else { return }
        var old = query
        old[kSecAttrAccessGroup as String] = "\(prefix).\(bundleId)"
        SecItemDelete(old as CFDictionary)
    }
}
