import SwiftUI

enum MeetCalPlatforms {
    static let sortOrder = ["red", "white", "blue", "stars", "stripes", "rogue"]

    static let neutralHex: UInt32 = 0x5C6370

    static let hexByKey: [String: UInt32] = [
        "red": 0xFF3B30,
        "white": 0x8E8E93,
        "blue": 0x007AFF,
        "stars": 0xAF52DE,
        "stripes": 0x34C759,
        "rogue": 0x000000,
        "green": 0x1E8E3E,
        "yellow": 0xB08900,
        "gold": 0xB8860B,
        "silver": 0x7A7A7F,
        "bronze": 0xA05A2C,
        "orange": 0xE8590C,
        "purple": 0x6F42C1,
        "pink": 0xD6336C,
        "black": 0x000000,
        "gray": 0x6E6E73,
        "grey": 0x6E6E73,
        "brown": 0x795548,
        "teal": 0x0B7A75,
        "navy": 0x1F3A93,
        "maroon": 0x800000,
    ]

    static func key(_ platform: String) -> String {
        platform.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()
    }

    static func hex(_ platform: String) -> UInt32 {
        let key = key(platform)
        if let exact = hexByKey[key] { return exact }
        let firstWord = key.split(separator: " ").first.map(String.init) ?? ""
        return hexByKey[firstWord] ?? neutralHex
    }

    static func hex(fromAppColor appColor: String?) -> UInt32? {
        guard let appColor, appColor.count == 7, appColor.hasPrefix("#") else { return nil }
        return UInt32(appColor.dropFirst(), radix: 16)
    }

    static func color(_ platform: String, appColor: String? = nil) -> Color {
        let hex = hex(fromAppColor: appColor) ?? hex(platform)
        return Color(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }

    static func precedes(_ lhs: String, _ rhs: String) -> Bool {
        let lhsKey = key(lhs)
        let rhsKey = key(rhs)
        let lhsRank = sortOrder.firstIndex(of: lhsKey) ?? sortOrder.count
        let rhsRank = sortOrder.firstIndex(of: rhsKey) ?? sortOrder.count
        return lhsRank == rhsRank ? lhsKey < rhsKey : lhsRank < rhsRank
    }
}
