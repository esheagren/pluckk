import SwiftUI
import JavaScriptCore

/// Arithmetic problems mixed into Practice. The problems, their difficulty and what comes next are
/// decided by the Drill engine in pluckk-core.js (packages/core/src/drill): adaptive practice that
/// aims at about 85% success and counts speed. It is a different algorithm from the card
/// scheduler on purpose, and it never touches cards or their reviews.

/// A problem on screen (DrillProblem in core).
struct ArithmeticProblem: Decodable, Equatable {
    let seq: Int
    let skillId: String
    let skill: String
    let prompt: String
    let sub: String?
    let placeholder: String
    let budgetMs: Int
    let review: Bool
}

/// What came of an answer (DrillOutcome in core).
struct ArithmeticOutcome: Decodable, Equatable {
    let correct: Bool
    /// Right, but over the time budget.
    let slow: Bool
    let answerText: String
    let why: String
    /// The move in this problem's own numbers.
    let lines: [String]
}

/// The problem being worked, what's typed so far, and how it went.
struct ArithmeticTurn: Equatable {
    let problem: ArithmeticProblem
    var typed = ""
    var outcome: ArithmeticOutcome?
    let shownAt = Date()

    /// Right and in time: it moves on by itself.
    var passed: Bool { outcome.map { $0.correct && !$0.slow } ?? false }
    /// Wrong or slow: the working stays up until Return.
    var needsReading: Bool { outcome != nil && !passed }

    /// What a key does while this problem is up.
    enum KeyAction: Equatable {
        /// Not ours: the key goes on to whatever else wants it.
        case pass
        /// Ours, and nothing happens (so a stray key can't rate the card behind).
        case swallow
        /// The answer so far becomes this.
        case edit(String)
        /// Check the answer.
        case submit
        /// On from the working shown after a miss or a slow answer.
        case next
    }

    /// Longest answer that can be typed; the longest real one is about a dozen characters.
    static let maxTyped = 24
    /// An answer starts with one of these. While the assistant's box holds the cursor and is
    /// blank, only these begin an answer, so a word typed to the assistant still reaches it.
    static let starts = "0123456789.-^"
    /// "6.8e7", "3/4", "68 million", "12%": everything the engine's answer checks read.
    static let allowed = starts + "/%,*×+ abcdefghijklmnopqrstuvwxyz"

    /// `besideBlankBox`: the assistant's (empty) box has the cursor, so keys that aren't clearly
    /// part of an answer are left for it.
    func action(keyCode: UInt16, characters: String?, besideBlankBox: Bool) -> KeyAction {
        let other: KeyAction = besideBlankBox ? .pass : .swallow
        if passed { return .swallow }                                   // moving on by itself
        if needsReading { return [36, 76, 49, 124].contains(keyCode) ? .next : other }   // Return, Space or →
        switch keyCode {
        case 36, 76: return typed.trimmingCharacters(in: .whitespaces).isEmpty ? other : .submit   // Return
        case 51: return typed.isEmpty ? other : .edit(String(typed.dropLast()))                    // Backspace
        case 53: return typed.isEmpty ? .pass : .edit("")                                          // Esc: start over
        default:
            guard let characters, characters.count == 1, let c = characters.lowercased().first else { return other }
            if typed.isEmpty {
                if c == " " { return other }
                if besideBlankBox && !Self.starts.contains(c) { return .pass }
            }
            guard Self.allowed.contains(c), typed.count < Self.maxTyped else { return .swallow }
            return .edit(typed + String(c))
        }
    }
}

@MainActor
final class ArithmeticStore {
    static let shared = ArithmeticStore()

    // MARK: How often

    /// The share of a session's items that are arithmetic: 0.25 is one in four, 0 is off.
    static let shareKey = "arithmetic.share"
    static let defaultShare = 0.25
    static let shares: [(label: String, value: Double)] = [
        ("Off", 0), ("1 in 10", 0.1), ("1 in 5", 0.2), ("1 in 4", 0.25), ("1 in 3", 1.0 / 3), ("1 in 2", 0.5), ("2 in 3", 2.0 / 3),
    ]
    static var share: Double {
        UserDefaults.standard.object(forKey: shareKey) == nil ? defaultShare : UserDefaults.standard.double(forKey: shareKey)
    }
    static func label(for share: Double) -> String {
        shares.min { abs($0.value - share) < abs($1.value - share) }?.label ?? "Off"
    }
    /// A right, in-time answer shows for this long before the next thing.
    static let advanceAfter: TimeInterval = 0.45

    // MARK: The engine

    private var context: JSContext?
    private var core: JSValue?

    /// On this Mac, beside the offline copy: the engine's state, and one line per answer.
    private var folder: URL {
        let url = PluckkFiles.localFolder.appendingPathComponent("offline", isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }
    private var stateFile: URL { folder.appendingPathComponent("drill-state.json") }
    private var attemptsFile: URL { folder.appendingPathComponent("drill-attempts.jsonl") }

    private func engine() -> JSValue? {
        if let core { return core }
        guard let script = Bundle.main.url(forResource: "pluckk-core", withExtension: "js"),
              let source = try? String(contentsOf: script, encoding: .utf8),
              let ctx = JSContext() else { return nil }
        ctx.exceptionHandler = { _, e in NSLog("Pluckk arithmetic engine: \(e?.toString() ?? "?")") }
        ctx.evaluateScript(source)
        guard let api = ctx.objectForKeyedSubscript("PluckkCore"), !api.isUndefined, api.hasProperty("drillLoad") else { return nil }
        api.invokeMethod("drillLoad", withArguments: [(try? String(contentsOf: stateFile, encoding: .utf8)) ?? ""])
        context = ctx
        core = api
        return api
    }

    private static func nowMs() -> Double { (Date().timeIntervalSince1970 * 1000).rounded() }

    /// The next problem, chosen from the state as it is now.
    func next() -> ArithmeticProblem? {
        guard let out = engine()?.invokeMethod("drillNext", withArguments: [Self.nowMs()])?.toString() else { return nil }
        return try? JSONDecoder().decode(ArithmeticProblem.self, from: Data(out.utf8))
    }

    /// Check the answer to the problem last dealt, and keep the new state and a line in the log.
    func answer(_ text: String, latencyMs: Int) -> ArithmeticOutcome? {
        guard let out = engine()?.invokeMethod("drillAnswer", withArguments: [text, latencyMs, Self.nowMs()])?.toString(),
              let object = try? JSONSerialization.jsonObject(with: Data(out.utf8)) as? [String: Any] else { return nil }
        if let state = object["state"], let data = try? JSONSerialization.data(withJSONObject: state) {
            try? data.write(to: stateFile, options: .atomic)
        }
        if let attempt = object["attempt"], var line = try? JSONSerialization.data(withJSONObject: attempt, options: [.sortedKeys]) {
            line.append(0x0A)
            if let handle = try? FileHandle(forWritingTo: attemptsFile) {
                defer { try? handle.close() }
                _ = try? handle.seekToEnd()
                try? handle.write(contentsOf: line)
            } else {
                try? line.write(to: attemptsFile, options: .atomic)
            }
        }
        return try? JSONDecoder().decode(ArithmeticOutcome.self, from: Data(out.utf8))
    }
}

// MARK: - View

/// An arithmetic problem where a card would be. The keys come from Practice's key monitor (see
/// PracticeSession.arithmeticKey): there is no text field to hold focus, so the answer can be
/// typed the moment the problem appears, and Return checks it.
struct ArithmeticCard: View {
    let turn: ArithmeticTurn
    let notice: String?
    let onContinue: () -> Void

    @Environment(\.colorScheme) private var colorScheme
    @AppStorage(CardTextScale.key) private var textScale = 1.0
    @AppStorage(ArithmeticStore.shareKey) private var share = ArithmeticStore.defaultShare
    @State private var caretOn = true

    private var isDark: Bool { colorScheme == .dark }
    private var primaryText: Color { isDark ? PluckkTheme.Dark.textPrimary : PluckkTheme.Light.textPrimary }
    private var answerText: Color { isDark ? PluckkTheme.Dark.answerText : PluckkTheme.Light.answerText }
    private var mutedText: Color { isDark ? PluckkTheme.Dark.textTertiary : PluckkTheme.Light.textTertiary }
    private var rule: Color { isDark ? PluckkTheme.Dark.cardBorder : PluckkTheme.Light.cardBorder }
    private var cardSurface: Color { isDark ? PluckkTheme.Dark.card : PluckkTheme.Light.card }
    private var good: Color { PluckkTheme.Dark.success }
    private var bad: Color { PluckkTheme.Dark.error }
    private var scale: CGFloat { CGFloat(textScale > 0 ? textScale : 1) }

    var body: some View {
        VStack(spacing: 14) {
            header
            card.padding(.horizontal, 20).padding(.vertical, 4)
            if let notice {
                Text(notice).font(.system(size: 12)).foregroundColor(bad).padding(.horizontal, 20)
            }
            Spacer(minLength: 0)
            footer.padding(.horizontal, 20).padding(.bottom, 18)
        }
        .padding(.top, 10)
    }

    private var header: some View {
        HStack(spacing: 8) {
            Text("ARITHMETIC")
                .font(.system(size: 10, weight: .semibold)).tracking(0.6)
                .foregroundColor(PluckkTheme.accent)
            Text(turn.problem.skill)
                .font(.system(size: 11, weight: .medium))
                .foregroundColor(mutedText)
                .lineLimit(1)
            if turn.problem.review {
                Text("AGAIN")
                    .font(.system(size: 10, weight: .semibold)).tracking(0.6)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(PluckkTheme.Dark.warning.opacity(0.14))
                    .foregroundColor(PluckkTheme.Dark.warning)
                    .cornerRadius(4)
                    .help("You missed this one a moment ago.")
            }
            Spacer()
            // How often arithmetic comes up, where it can be changed without leaving Practice.
            Menu {
                ForEach(ArithmeticStore.shares, id: \.label) { option in
                    Button(option.value == 0 ? "Off" : "\(option.label) items") { share = option.value }
                }
            } label: {
                Text(ArithmeticStore.label(for: share)).font(.system(size: 11, weight: .medium))
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
            .foregroundColor(mutedText)
            .help("How much of a session is arithmetic. Also in Settings.")
            SiteGateChip()
        }
        .padding(.horizontal, 22)
    }

    private var card: some View {
        VStack(spacing: 18) {
            VStack(spacing: 6) {
                Text(turn.problem.prompt)
                    .font(.system(size: (turn.problem.prompt.count <= 16 ? 38 : turn.problem.prompt.count <= 30 ? 28 : 21) * scale, weight: .semibold, design: .rounded))
                    .monospacedDigit()
                    .foregroundColor(primaryText)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                if let sub = turn.problem.sub {
                    Text(sub).font(.system(size: 12 * scale)).foregroundColor(mutedText)
                }
            }
            field
            if let outcome = turn.outcome, turn.needsReading { working(outcome) }
        }
        .padding(.horizontal, 24)
        .padding(.vertical, 36)
        .frame(maxWidth: .infinity, minHeight: 220)
        .background(cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(rule.opacity(0.7), lineWidth: 1))
        .shadow(color: Color.black.opacity(isDark ? 0.55 : 0.10), radius: 12, y: 4)
        .contentShape(Rectangle())
        .onTapGesture {
            PluckkPanel.shared?.hostWindow.makeFirstResponder(nil)   // a click takes the keys back from the assistant's box
            if turn.needsReading { onContinue() }
        }
    }

    /// What's been typed, with a caret; green or red once it's checked.
    private var field: some View {
        let tint: Color = turn.outcome == nil ? rule : turn.outcome!.correct ? good : bad
        return HStack(spacing: 1) {
            if turn.typed.isEmpty && turn.outcome == nil {
                caret
                Text(turn.problem.placeholder).foregroundColor(mutedText.opacity(0.7))
            } else {
                Text(turn.typed).foregroundColor(turn.outcome == nil ? primaryText : tint)
                    .strikethrough(turn.outcome?.correct == false, color: bad.opacity(0.7))
                if turn.outcome == nil { caret }
                if turn.outcome?.correct == true {
                    Image(systemName: "checkmark").font(.system(size: 13 * scale, weight: .bold)).foregroundColor(good).padding(.leading, 8)
                }
            }
        }
        .font(.system(size: 22 * scale, weight: .medium, design: .rounded))
        .monospacedDigit()
        .lineLimit(1)
        .padding(.horizontal, 18).padding(.vertical, 9)
        .frame(minWidth: 170)
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(tint.opacity(turn.outcome == nil ? 0.9 : 0.8), lineWidth: turn.outcome == nil ? 1 : 1.5))
        .onAppear { withAnimation(.easeInOut(duration: 0.55).repeatForever(autoreverses: true)) { caretOn = false } }
    }

    private var caret: some View {
        Rectangle().fill(PluckkTheme.accent).frame(width: 2, height: 24 * scale).opacity(caretOn ? 1 : 0.15)
    }

    /// After a miss: the answer, then the move in these numbers. After a slow right answer: the quicker way.
    private func working(_ outcome: ArithmeticOutcome) -> some View {
        VStack(spacing: 8) {
            if outcome.correct {
                Text("Right, but slow. A quicker way:").font(.system(size: 12 * scale)).foregroundColor(mutedText)
            } else {
                Text(outcome.answerText)
                    .font(.system(size: 24 * scale, weight: .semibold, design: .rounded)).monospacedDigit()
                    .foregroundColor(primaryText)
            }
            ForEach(Array((outcome.lines.isEmpty ? [outcome.why] : outcome.lines).enumerated()), id: \.offset) { _, line in
                Text(line)
                    .font(.system(size: 15 * scale))
                    .foregroundColor(answerText)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.top, 4)
        .transition(.opacity)
    }

    private var footer: some View {
        HStack(spacing: 6) {
            Spacer()
            if turn.needsReading {
                Button(action: onContinue) {
                    HStack(spacing: 6) { Text("Continue"); KeyCap("↩") }
                }
                .buttonStyle(PillButtonStyle(prominent: true))
            } else if turn.outcome == nil {
                KeyCap("↩")
                Text("check").font(.system(size: 11)).foregroundColor(mutedText)
            }
            Spacer()
        }
        .frame(height: 30)
    }
}

/// The Settings row: how much of a session is arithmetic.
struct ArithmeticSettingsRow: View {
    @AppStorage(ArithmeticStore.shareKey) private var share = ArithmeticStore.defaultShare

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Arithmetic")
                Spacer()
                Picker("", selection: Binding(
                    get: { ArithmeticStore.label(for: share) },
                    set: { label in share = ArithmeticStore.shares.first { $0.label == label }?.value ?? 0 })) {
                    ForEach(ArithmeticStore.shares, id: \.label) { Text($0.label).tag($0.label) }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .fixedSize()
            }
            Text(share == 0 ? "No arithmetic in Practice."
                 : "About \(ArithmeticStore.label(for: share)) items in a session is a mental arithmetic problem, placed at random among the cards. Each one counts toward the site gate like a card.")
                .font(.caption)
                .foregroundColor(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.callout)
    }
}
