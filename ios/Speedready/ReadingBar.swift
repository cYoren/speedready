// The reading bar as Liquid Glass, iOS 26 and later. It floats over the page, which scrolls beneath it.
// The page stays in charge: it reports what the bar should say (window.nativeBar in web/index.html),
// and each button here presses the page's own. Below iOS 26 the page keeps drawing its own bar.
#if compiler(>=6.2)
import SwiftUI
import WebKit

@available(iOS 26.0, *)
struct ReadingBarState: Equatable {
    var visible = false, light = false
    var play = "", wpm = "", back = "", slower = "", faster = ""

    init() {}
    init?(_ body: Any) {
        guard let p = body as? [String: Any] else { return nil }
        visible = p["visible"] as? Bool ?? false
        light = p["light"] as? Bool ?? false
        play = p["play"] as? String ?? ""
        wpm = p["wpm"] as? String ?? ""
        back = p["back"] as? String ?? ""
        slower = p["slower"] as? String ?? ""
        faster = p["faster"] as? String ?? ""
    }
}

@available(iOS 26.0, *)
@Observable final class ReadingBarModel {
    var state = ReadingBarState()
    @ObservationIgnored var press: (String) -> Void = { _ in }
}

@available(iOS 26.0, *)
struct ReadingBar: View {
    let model: ReadingBarModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    // The page's --accent, dark and light. Its label is the page's too: dark ink on the bright red,
    // white on the deep one, both past 4.5:1.
    private var accent: Color {
        model.state.light ? Color(red: 0xd3 / 255, green: 0x2f / 255, blue: 0x2f / 255)
                          : Color(red: 1, green: 0x52 / 255, blue: 0x52 / 255)
    }
    private var ink: Color { model.state.light ? .white : Color(red: 0x10 / 255, green: 0x10 / 255, blue: 0x12 / 255) }

    var body: some View {
        GlassEffectContainer(spacing: 8) {
            HStack(spacing: 8) {
                button("b-back", icon: "arrow.counterclockwise", label: model.state.back)
                    .glassEffect(.regular.interactive(), in: .circle)
                Button { model.press("play") } label: {
                    // The page's label already names the action (Start, Pause, Resume) in its language.
                    Text(model.state.play).fontWeight(.semibold).foregroundStyle(ink)
                        .lineLimit(1).minimumScaleFactor(0.7)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .contentShape(.capsule)
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.tint(accent).interactive(), in: .capsule)
                HStack(spacing: 0) {
                    button("slower", icon: "minus", label: model.state.slower).accessibilityValue(model.state.wpm)
                    Text(model.state.wpm).font(.footnote).monospacedDigit().lineLimit(1).fixedSize()
                        .frame(minWidth: 36)
                        .accessibilityHidden(true)   // the buttons on each side read it out as their value
                    button("faster", icon: "plus", label: model.state.faster).accessibilityValue(model.state.wpm)
                }
                .glassEffect(.regular.interactive(), in: .capsule)
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)   // the row has one line to live on
        .frame(maxWidth: 560)
        .padding(.horizontal, 16)
        .padding(.bottom, 4)
        .environment(\.colorScheme, model.state.light ? .light : .dark)
        .opacity(model.state.visible ? 1 : 0)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: model.state.visible)
        .accessibilityHidden(!model.state.visible)
    }

    private func button(_ id: String, icon: String, label: String) -> some View {
        Button { model.press(id) } label: {
            Image(systemName: icon).font(.body.weight(.medium)).frame(width: 50, height: 50).contentShape(.circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

/// Puts the bar over the web view and carries messages both ways.
@available(iOS 26.0, *)
final class ReadingBarHost: NSObject, WKScriptMessageHandler {
    private let model = ReadingBarModel()
    private lazy var host = UIHostingController(rootView: ReadingBar(model: model))

    func attach(to parent: UIViewController, over web: WKWebView) {
        model.press = { [weak web] id in
            web?.evaluateJavaScript("document.getElementById('\(id)').click()", completionHandler: nil)
        }
        parent.addChild(host)
        host.view.backgroundColor = .clear
        host.sizingOptions = .intrinsicContentSize
        host.view.isHidden = true   // out of the way of touches until the page asks for it
        host.view.translatesAutoresizingMaskIntoConstraints = false
        web.addSubview(host.view)
        // No wider than the bar itself, or on an iPad its clear sides would take the page's taps and scrolls.
        let fill = host.view.widthAnchor.constraint(equalTo: web.safeAreaLayoutGuide.widthAnchor)
        fill.priority = .defaultHigh
        NSLayoutConstraint.activate([
            host.view.centerXAnchor.constraint(equalTo: web.safeAreaLayoutGuide.centerXAnchor),
            host.view.widthAnchor.constraint(lessThanOrEqualToConstant: 592),   // 560 and 16 of padding each side
            host.view.bottomAnchor.constraint(equalTo: web.safeAreaLayoutGuide.bottomAnchor),
            fill,
        ])
        host.didMove(toParent: parent)
    }

    /// The page is gone; hide until its replacement reports in.
    func reset() {
        model.state = ReadingBarState()
        host.view.isHidden = true
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let state = ReadingBarState(message.body) else { return }
        model.state = state
        host.view.isHidden = !state.visible
    }
}
#endif
