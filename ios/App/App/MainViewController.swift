import UIKit
import WebKit
import Capacitor

/// Main screen of the PCG Portal app.
///
/// The portal page starts below the status bar and above the home indicator (contentInset "always"),
/// which leaves two strips the page itself doesn't draw. This controller paints those strips with the
/// colour the page is actually showing at its top and bottom edges (read from the rendered pixels, so
/// gradients and theme changes are matched too), giving an edge-to-edge look in light and dark mode,
/// and switches the status bar text between light and dark to stay readable. The live site is unchanged.
class MainViewController: CAPBridgeViewController {
    private let topStrip = UIView()
    private let bottomStrip = UIView()
    private var edgeBarStyle: UIStatusBarStyle = .lightContent
    private var sampleTimer: Timer?
    private var sampling = false

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        guard let webView = webView else { return }
        for strip in [topStrip, bottomStrip] {
            strip.isUserInteractionEnabled = false
            strip.backgroundColor = webView.backgroundColor
            webView.addSubview(strip)
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        guard let webView = webView else { return }
        // Size the strips to exactly the status bar area and the home indicator area.
        let bounds = webView.bounds
        let insets = edgeInsets
        topStrip.frame = CGRect(x: 0, y: 0, width: bounds.width, height: insets.top)
        bottomStrip.frame = CGRect(x: 0, y: bounds.height - insets.bottom,
                                   width: bounds.width, height: insets.bottom)
        // Keep the strips above page content that scrolls underneath them.
        webView.bringSubviewToFront(topStrip)
        webView.bringSubviewToFront(bottomStrip)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        sampleTimer?.invalidate()
        // A few times a second is enough to follow page changes, theme toggles and scrolling.
        sampleTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            self?.sampleEdges()
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        sampleTimer?.invalidate()
        sampleTimer = nil
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { edgeBarStyle }

    private var edgeInsets: UIEdgeInsets { view.window?.safeAreaInsets ?? view.safeAreaInsets }

    /// Reads a thin row of rendered page pixels just inside the top and bottom edges.
    private func sampleEdges() {
        guard !sampling, let webView = webView, webView.window != nil else { return }
        let bounds = webView.bounds
        let insets = edgeInsets
        guard bounds.width > 0, bounds.height > insets.top + insets.bottom + 4 else { return }
        sampling = true

        let topRect = CGRect(x: 0, y: insets.top, width: bounds.width, height: 2)
        let bottomRect = CGRect(x: 0, y: bounds.height - insets.bottom - 2, width: bounds.width, height: 2)
        snapshotColor(webView, rect: topRect) { [weak self] top in
            self?.snapshotColor(webView, rect: bottomRect) { bottom in
                self?.sampling = false
                self?.apply(top: top, bottom: bottom)
            }
        }
    }

    private func snapshotColor(_ webView: WKWebView, rect: CGRect, completion: @escaping (UIColor?) -> Void) {
        let config = WKSnapshotConfiguration()
        config.rect = rect
        config.snapshotWidth = 40
        config.afterScreenUpdates = false
        webView.takeSnapshot(with: config) { image, _ in
            completion(image.flatMap(Self.averageColor))
        }
    }

    private var pendingTop: UIColor?
    private var pendingBottom: UIColor?

    private func apply(top newTop: UIColor?, bottom newBottom: UIColor?) {
        // Only change a strip once the same colour is seen on two samples in a row. During a page
        // change the web view briefly shows its own dark background; this keeps that from flashing.
        let top = newTop.flatMap { c in pendingTop.map { Self.same($0, c) } == true ? c : nil }
        let bottom = newBottom.flatMap { c in pendingBottom.map { Self.same($0, c) } == true ? c : nil }
        pendingTop = newTop
        pendingBottom = newBottom

        if let top = top, !Self.same(topStrip.backgroundColor, top) {
            topStrip.backgroundColor = top
            // What shows behind the page while a tab is switching: the page's own colour, not black.
            webView?.isOpaque = false
            webView?.backgroundColor = top
            webView?.scrollView.backgroundColor = top
            let style: UIStatusBarStyle = Self.isLight(top) ? .darkContent : .lightContent
            if style != edgeBarStyle {
                edgeBarStyle = style
                setNeedsStatusBarAppearanceUpdate()
            }
        }
        if let bottom = bottom, !Self.same(bottomStrip.backgroundColor, bottom) {
            bottomStrip.backgroundColor = bottom
        }
    }

    /// Average colour of an image, computed by drawing it into a single pixel.
    private static func averageColor(_ image: UIImage) -> UIColor? {
        guard let cg = image.cgImage else { return nil }
        var pixel = [UInt8](repeating: 0, count: 4)
        guard let ctx = CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                  space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        ctx.interpolationQuality = .medium
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return UIColor(red: CGFloat(pixel[0]) / 255, green: CGFloat(pixel[1]) / 255,
                       blue: CGFloat(pixel[2]) / 255, alpha: 1)
    }

    private static func same(_ a: UIColor?, _ b: UIColor) -> Bool {
        guard let a = a else { return false }
        var r1: CGFloat = 0, g1: CGFloat = 0, b1: CGFloat = 0, a1: CGFloat = 0
        var r2: CGFloat = 0, g2: CGFloat = 0, b2: CGFloat = 0, a2: CGFloat = 0
        a.getRed(&r1, green: &g1, blue: &b1, alpha: &a1)
        b.getRed(&r2, green: &g2, blue: &b2, alpha: &a2)
        return abs(r1 - r2) < 0.01 && abs(g1 - g2) < 0.01 && abs(b1 - b2) < 0.01
    }

    private static func isLight(_ color: UIColor) -> Bool {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        color.getRed(&r, green: &g, blue: &b, alpha: &a)
        return (0.299 * r + 0.587 * g + 0.114 * b) > 0.6
    }
}
