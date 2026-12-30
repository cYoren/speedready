// Speedready for iOS: a native shell around the web reader in ../web, the same way the Android app is.
// The page does the reading; this file only gives it what a browser tab would: its files (offline, from
// the app bundle), dialogs, downloads (the Anki export), links out to Safari, and speech that plays with
// the silent switch on.
import AVFoundation
import UIKit
import UniformTypeIdentifiers
import WebKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)   // read-aloud is the point, not a ringtone
        return true
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = ReaderViewController()
        window.makeKeyAndVisible()
        self.window = window
    }

    // Never keep the screen awake once the app leaves the foreground: the page's wake lock
    // request belongs to the reader, not to a background or inactive app. Reapplying the last
    // request on sceneDidBecomeActive restores it after Control Center, the notification shade
    // or a share sheet interrupted the app, even if the page never sends keepAwake again.
    func sceneWillResignActive(_ scene: UIScene) { UIApplication.shared.isIdleTimerDisabled = false }
    func sceneDidEnterBackground(_ scene: UIScene) { UIApplication.shared.isIdleTimerDisabled = false }
    func sceneDidBecomeActive(_ scene: UIScene) {
        (window?.rootViewController as? ReaderViewController)?.reapplyKeepAwake()
    }
}

final class ReaderViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler, UIDocumentPickerDelegate {
    private static let start = URL(string: "speedready://app/index.html")!
    private var web: WKWebView!
    private var themeObservation: NSKeyValueObservation?
    private var lightPage = false
    private var downloadURL: URL?
    private var readingBar: NSObject?   // a ReadingBarHost, which only iOS 26 knows
    /// Last keepAwake request from the page; applied only while the scene is foreground active.
    private var wakeRequested = false

    override func loadView() {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(BundleSchemeHandler(), forURLScheme: "speedready")
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.userContentController.add(WeakScriptMessageHandler(target: self), name: "scanFolder")   // "Find books" in the library
        config.userContentController.add(WeakScriptMessageHandler(target: self), name: "keepAwake")     // keep the screen awake while reading
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            let bar = ReadingBarHost()
            config.userContentController.add(WeakScriptMessageHandler(target: bar), name: "readingBar")   // the page sees this and hides its own bar
            readingBar = bar
        }
        #endif
        web = WKWebView(frame: .zero, configuration: config)
        web.isOpaque = false
        web.backgroundColor = UIColor(red: 0x10 / 255, green: 0x10 / 255, blue: 0x12 / 255, alpha: 1)
        web.scrollView.contentInsetAdjustmentBehavior = .never   // the page pads itself with env(safe-area-inset-*)
        web.navigationDelegate = self
        web.uiDelegate = self
        #if DEBUG
        web.isInspectable = true   // Safari > Develop, on a Mac
        #endif
        // the page's <meta name="theme-color"> follows its light/dark setting; the status bar follows the page
        themeObservation = web.observe(\.themeColor, options: [.new]) { [weak self] web, _ in
            guard let self, let color = web.themeColor else { return }
            var white: CGFloat = 0
            color.getWhite(&white, alpha: nil)
            self.lightPage = white > 0.5
            web.backgroundColor = color
            self.setNeedsStatusBarAppearanceUpdate()
        }
        view = web
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) { (readingBar as? ReadingBarHost)?.attach(to: self, over: web) }
        #endif
        web.load(URLRequest(url: Self.start))
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { lightPage ? .darkContent : .lightContent }

    // MARK: wake lock: the page requests the screen stay awake while reading; the scene lifecycle re-applies it

    func setWakeRequested(_ on: Bool) {
        wakeRequested = on
        applyWakeLock()
    }

    func reapplyKeepAwake() {
        if Thread.isMainThread { applyWakeLock() }
        else { DispatchQueue.main.async { [weak self] in self?.applyWakeLock() } }
    }

    private func applyWakeLock() {
        let active = viewIfLoaded?.window?.windowScene?.activationState == .foregroundActive
        UIApplication.shared.isIdleTimerDisabled = wakeRequested && active
    }

    // MARK: "Find books": the reader picks a folder, we list its books, the page lets them choose which to add

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == "keepAwake" {
            let on: Bool
            if let value = message.body as? Bool { on = value }
            else if let number = message.body as? NSNumber { on = number.boolValue }
            else { on = false }
            DispatchQueue.main.async { [weak self] in self?.setWakeRequested(on) }
            return
        }
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
        picker.delegate = self
        present(picker, animated: true)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let folder = urls.first else { return }
        BundleSchemeHandler.found.removeAll()
        _ = folder.startAccessingSecurityScopedResource()   // kept open: the page reads the chosen books right after
        var list: [[String: Any]] = []
        let keys: [URLResourceKey] = [.fileSizeKey, .isRegularFileKey]
        let walk = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles, .skipsPackageDescendants])
        while let url = walk?.nextObject() as? URL, list.count < 500 {
            guard ["epub", "pdf", "txt"].contains(url.pathExtension.lowercased()),
                  let v = try? url.resourceValues(forKeys: Set(keys)), v.isRegularFile == true else { continue }
            let id = String(list.count)
            BundleSchemeHandler.found[id] = url
            list.append(["name": url.lastPathComponent, "size": v.fileSize ?? 0, "uri": id])
        }
        let json = (try? JSONSerialization.data(withJSONObject: list)).flatMap { String(data: $0, encoding: .utf8) } ?? "[]"
        web.evaluateJavaScript("booksFound(\(json))")
    }

    // MARK: navigation: our pages stay, dictionary and source links go to Safari, <a download> becomes a download

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload { return decisionHandler(.download) }
        if let url = action.request.url, url.scheme == "http" || url.scheme == "https" {
            UIApplication.shared.open(url)
            return decisionHandler(.cancel)
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(response.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {   // iOS reclaims memory from background web views
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) { (readingBar as? ReadingBarHost)?.reset() }
        #endif
        webView.reload()
    }

    // MARK: downloads: the Anki export lands in a temp file and goes out through the share sheet

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(suggestedFilename)
        try? FileManager.default.removeItem(at: url)
        downloadURL = url
        completionHandler(url)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let url = downloadURL else { return }
        let share = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        share.popoverPresentationController?.sourceView = view   // iPad shows it as a popover
        share.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.maxY - 90, width: 1, height: 1)
        present(share, animated: true)
    }

    // MARK: window.open, alert(), confirm()

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { UIApplication.shared.open(url) }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .destructive) { _ in completionHandler(true) })
        present(alert, animated: true)
    }

    deinit {
        let controller = web?.configuration.userContentController
        controller?.removeScriptMessageHandler(forName: "scanFolder")
        controller?.removeScriptMessageHandler(forName: "keepAwake")
        controller?.removeScriptMessageHandler(forName: "readingBar")
    }
}

/// Forwards script messages without retaining the view controller, so the web view's user
/// content controller does not keep its delegate alive forever.
final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}

/// Serves speedready://app/<path> from the bundled web/ folder, so fetch() of the dictionary works offline
/// (file:// URLs cannot be fetched). Nothing outside web/ is reachable.
final class BundleSchemeHandler: NSObject, WKURLSchemeHandler {
    private let root = Bundle.main.resourceURL!.appendingPathComponent("web").standardizedFileURL
    /** What the last folder scan found, by the id the page was given: the only outside files ever served. */
    static var found: [String: URL] = [:]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        if url.path == "/device-file" {
            let id = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "u" })?.value
            if let id, let file = Self.found[id], let data = try? Data(contentsOf: file) {
                task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/octet-stream", "Content-Length": String(data.count)])!)
                task.didReceive(data)
            } else {
                task.didReceive(HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: [:])!)
            }
            task.didFinish()
            return
        }
        let path = url.path.isEmpty || url.path == "/" ? "index.html" : String(url.path.dropFirst())
        let file = root.appendingPathComponent(path).standardizedFileURL
        guard file.path.hasPrefix(root.path + "/"), let data = try? Data(contentsOf: file) else {
            task.didReceive(HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: [:])!)
            task.didFinish()
            return
        }
        let headers = ["Content-Type": Self.mime(file.pathExtension), "Content-Length": String(data.count)]
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

    static func mime(_ ext: String) -> String {
        switch ext {
        case "html": return "text/html; charset=utf-8"
        case "js": return "text/javascript; charset=utf-8"
        case "json", "webmanifest": return "application/json"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "gz": return "application/gzip"
        default: return "application/octet-stream"
        }
    }
}
