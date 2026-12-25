import UIKit

/// Листы из ядра (мм, Y вверх) -> векторный PDF.
enum PdfWriter {
    private static let mm: CGFloat = 72 / 25.4

    static func data(_ pages: [PdfPage]) -> Data {
        UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 210 * mm, height: 297 * mm)).pdfData { pdf in
            for page in pages {
                pdf.beginPage(withBounds: CGRect(x: 0, y: 0, width: CGFloat(page.w) * mm, height: CGFloat(page.h) * mm), pageInfo: [:])
                for e in page.prims { draw(e, pdf.cgContext, CGFloat(page.h)) }
            }
        }
    }

    private static func color(_ layer: String) -> UIColor {
        switch layer {
        case "OBMER-DIM": return UIColor(red: 0, green: 0.3, blue: 0.22, alpha: 1)
        case "OBMER-NUM": return UIColor(red: 0.7, green: 0.1, blue: 0.1, alpha: 1)
        case "OBMER-OPEN": return UIColor(red: 0, green: 0.35, blue: 0.6, alpha: 1)
        case "OBMER-HID": return .gray
        default: return .black
        }
    }

    private static func draw(_ e: Prim, _ ctx: CGContext, _ height: CGFloat) {
        let p = e.p.map { CGFloat($0) }, c = color(e.lay)
        func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x * mm, y: (height - y) * mm) }
        ctx.saveGState()
        defer { ctx.restoreGState() }
        ctx.setStrokeColor(c.cgColor)
        ctx.setLineCap(.round)
        ctx.setLineWidth(max(CGFloat(e.w), 0.15) * mm)
        switch e.k {
        case "l":
            if e.lay == "OBMER-HID" { ctx.setLineCap(.butt); ctx.setLineDash(phase: 0, lengths: [2 * mm, 1 * mm]) }
            ctx.move(to: at(p[0], p[1]))
            ctx.addLine(to: at(p[2], p[3]))
            ctx.strokePath()
        case "a":
            var sweep = (p[4] - p[3]).truncatingRemainder(dividingBy: 360)
            if sweep <= 0 { sweep += 360 }
            for i in 0...48 {
                let a = (p[3] + sweep * CGFloat(i) / 48) * .pi / 180
                let q = at(p[0] + p[2] * cos(a), p[1] + p[2] * sin(a))
                if i == 0 { ctx.move(to: q) } else { ctx.addLine(to: q) }
            }
            ctx.strokePath()
        default:
            guard let s = e.s, !s.isEmpty else { return }
            let base = UIFont.systemFont(ofSize: 100)
            let font = UIFont.systemFont(ofSize: p[2] * mm / (base.capHeight / 100))
            let line = NSAttributedString(string: s, attributes: [.font: font, .foregroundColor: c])
            let width = line.size().width
            var k: CGFloat = 0.82               // чертёжный шрифт уже системного
            if let mw = e.mw, width * k > CGFloat(mw) * mm { k = CGFloat(mw) * mm / width }
            let o = at(p[0], p[1])
            ctx.translateBy(x: o.x, y: o.y)
            ctx.rotate(by: -p[3] * .pi / 180)
            ctx.scaleBy(x: k, y: 1)
            line.draw(at: CGPoint(x: e.al == 1 ? -width / 2 : 0, y: -font.ascender))
        }
    }
}
