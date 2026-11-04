import SwiftUI

struct PairingView: View {
    @EnvironmentObject private var model: AppModel
    @State private var code = ""
    @State private var isPairing = false
    @State private var errorText: String?

    private static let keyHeight: CGFloat = 40
    private let keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"]
    private let columns = Array(repeating: GridItem(.flexible(), spacing: 4), count: 3)

    var body: some View {
        VStack(spacing: 4) {
            Text(errorText ?? (code.isEmpty ? "Enter pairing code" : String(code)))
                .font(code.isEmpty || errorText != nil ? .caption2 : .title3.monospacedDigit())
                .foregroundStyle(errorText == nil ? Color.primary : Color.red)
                .lineLimit(2)
                .minimumScaleFactor(0.7)
                .frame(height: 26)
                .accessibilityIdentifier("pairing-display")
            LazyVGrid(columns: columns, spacing: 4) {
                ForEach(keys, id: \.self) { key in
                    if key.isEmpty {
                        Color.clear.frame(height: Self.keyHeight)
                    } else {
                        // watchOS's bordered style keeps its own 55pt height, so overlapping keys steal taps.
                        Button { tap(key) } label: {
                            Text(key)
                                .font(.title3.monospacedDigit())
                                .frame(maxWidth: .infinity)
                                .frame(height: Self.keyHeight)
                                .background(.white.opacity(0.16), in: RoundedRectangle(cornerRadius: 10))
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(key == "⌫" ? "Delete" : key)
                        .disabled(isPairing)
                    }
                }
            }
        }
        .overlay { if isPairing { ProgressView() } }
    }

    private func tap(_ key: String) {
        errorText = nil
        if key == "⌫" {
            if !code.isEmpty { code.removeLast() }
            return
        }
        guard code.count < 6 else { return }
        code.append(key)
        guard code.count == 6 else { return }
        let submitted = code
        isPairing = true
        Task {
            defer { isPairing = false }
            do {
                try await model.pair(code: submitted)
            } catch {
                code = ""
                errorText = (error as? HelperError)?.errorDescription ?? "Couldn't reach the helper."
            }
        }
    }
}
