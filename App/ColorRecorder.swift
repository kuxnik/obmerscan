import ARKit
import RoomPlan
import simd

/// Запоминает уменьшенные кадры во время съёмки, а потом находит цвет каждой стены, пола и двери.
/// Кадры живут только в памяти и никуда не сохраняются.
final class ColorRecorder {
    private struct Shot {
        var view: simd_float4x4         // мир -> камера
        var eye: SIMD3<Float>
        var fx: Float, fy: Float, cx: Float, cy: Float      // в долях ширины и высоты кадра
        var rgb: [UInt8]
        var depth: [Float]              // пусто, если глубины нет
    }
    private static let w = 160, h = 120, dw = 64, dh = 48
    private var shots: [Shot] = []
    private var step = 1, tick = 0

    func add(_ frame: ARFrame) {
        guard case .normal = frame.camera.trackingState else { return }
        tick += 1
        guard tick % step == 0, let rgb = Self.pixels(frame.capturedImage) else { return }
        let k = frame.camera.intrinsics, size = frame.camera.imageResolution, m = frame.camera.transform
        let sw = Float(size.width), sh = Float(size.height)
        shots.append(Shot(view: m.inverse, eye: SIMD3(m.columns.3.x, m.columns.3.y, m.columns.3.z),
                          fx: k.columns.0.x / sw, fy: k.columns.1.y / sh, cx: k.columns.2.x / sw, cy: k.columns.2.y / sh,
                          rgb: rgb, depth: Self.depth(frame.sceneDepth?.depthMap)))
        if shots.count >= 600 {         // длинная съёмка: прореживаем, память не растёт
            shots = shots.enumerated().filter { $0.offset % 2 == 0 }.map(\.element)
            step *= 2
        }
    }

    private static func pixels(_ buffer: CVPixelBuffer) -> [UInt8]? {
        guard CVPixelBufferGetPlaneCount(buffer) == 2 else { return nil }
        CVPixelBufferLockBaseAddress(buffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        guard let y0 = CVPixelBufferGetBaseAddressOfPlane(buffer, 0), let c0 = CVPixelBufferGetBaseAddressOfPlane(buffer, 1) else { return nil }
        let yp = y0.assumingMemoryBound(to: UInt8.self), cp = c0.assumingMemoryBound(to: UInt8.self)
        let ys = CVPixelBufferGetBytesPerRowOfPlane(buffer, 0), cs = CVPixelBufferGetBytesPerRowOfPlane(buffer, 1)
        let width = CVPixelBufferGetWidth(buffer), height = CVPixelBufferGetHeight(buffer)
        var out = [UInt8](repeating: 0, count: w * h * 3)
        for j in 0..<h {
            let y = (j * 2 + 1) * height / (h * 2)
            for i in 0..<w {
                let x = (i * 2 + 1) * width / (w * 2)
                let l = Float(yp[y * ys + x]), q = (y / 2) * cs + (x / 2) * 2
                let b = Float(cp[q]) - 128, r = Float(cp[q + 1]) - 128
                let o = (j * w + i) * 3
                out[o] = byte(l + 1.402 * r)
                out[o + 1] = byte(l - 0.344 * b - 0.714 * r)
                out[o + 2] = byte(l + 1.772 * b)
            }
        }
        return out
    }

    private static func byte(_ v: Float) -> UInt8 { UInt8(max(0, min(255, v))) }

    private static func depth(_ map: CVPixelBuffer?) -> [Float] {
        guard let map, CVPixelBufferGetPixelFormatType(map) == kCVPixelFormatType_DepthFloat32 else { return [] }
        CVPixelBufferLockBaseAddress(map, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(map, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(map) else { return [] }
        let row = CVPixelBufferGetBytesPerRow(map), width = CVPixelBufferGetWidth(map), height = CVPixelBufferGetHeight(map)
        var out = [Float](repeating: 0, count: dw * dh)
        for j in 0..<dh {
            let line = (base + (j * 2 + 1) * height / (dh * 2) * row).assumingMemoryBound(to: Float32.self)
            for i in 0..<dw { out[j * dw + i] = line[(i * 2 + 1) * width / (dw * 2)] }
        }
        return out
    }

    // MARK: раскраска

    private struct Blocker {
        var a: SIMD2<Float>, b: SIMD2<Float>
    }

    /// Цвет точки в кадре или nil, если точка не видна.
    private func sample(_ p: SIMD3<Float>, _ s: Shot, _ walls: [Blocker]) -> (UInt8, UInt8, UInt8)? {
        let c = s.view * SIMD4<Float>(p.x, p.y, p.z, 1)
        let z = -c.z
        guard z > 0.4, z < 5 else { return nil }
        let u = s.fx * c.x / z + s.cx, v = s.cy - s.fy * c.y / z
        guard u > 0.03, u < 0.97, v > 0.03, v < 0.97 else { return nil }
        if !s.depth.isEmpty {
            let d = s.depth[Int(v * Float(Self.dh)) * Self.dw + Int(u * Float(Self.dw))]
            if d > 0, abs(d - z) > 0.12 + 0.03 * z { return nil }        // мебель или другая стена
        } else {
            let e = SIMD2(s.eye.x, s.eye.z), q = SIMD2(p.x, p.z), r = q - e
            for w in walls {
                let t: SIMD2<Float> = w.b - w.a
                let k: Float = r.x * t.y - r.y * t.x
                guard abs(k) > 1e-5 else { continue }
                let o: SIMD2<Float> = w.a - e
                let along: Float = (o.x * t.y - o.y * t.x) / k
                let side: Float = (o.x * r.y - o.y * r.x) / k
                if along > 0.02, along < 0.97, side > 0, side < 1 { return nil }
            }
        }
        let o = (Int(v * Float(Self.h)) * Self.w + Int(u * Float(Self.w))) * 3
        return (s.rgb[o], s.rgb[o + 1], s.rgb[o + 2])
    }

    private struct Bag {
        var r = [Int](repeating: 0, count: 256), g = [Int](repeating: 0, count: 256), b = [Int](repeating: 0, count: 256)
        var n = 0
        mutating func add(_ c: (UInt8, UInt8, UInt8)) { r[Int(c.0)] += 1; g[Int(c.1)] += 1; b[Int(c.2)] += 1; n += 1 }
        /// Медиана: картины, тени и блики на неё почти не влияют.
        var median: [Int]? {
            guard n >= 30 else { return nil }
            func mid(_ h: [Int]) -> Int {
                var sum = 0
                for i in 0..<256 { sum += h[i]; if sum * 2 >= n { return i } }
                return 255
            }
            return [mid(r), mid(g), mid(b)]
        }
    }

    func paint(_ input: ScanInput) -> ScanInput {
        guard !shots.isEmpty else { return input }
        var out = input
        func end(_ s: ScanSurface, _ k: Double) -> SIMD2<Float> {
            let x: Double = s.c[0] + s.a[0] * s.w * k, z: Double = s.c[2] + s.a[1] * s.w * k
            return SIMD2<Float>(Float(x), Float(z))
        }
        let walls = input.walls.map { Blocker(a: end($0, -0.5), b: end($0, 0.5)) }

        func colors(_ s: ScanSurface, holes: [ScanSurface]) -> (l: [Int]?, r: [Int]?) {
            var left = Bag(), right = Bag()
            let center = SIMD3<Float>(Float(s.c[0]), Float(s.c[1]), Float(s.c[2])), axis = SIMD3<Float>(Float(s.a[0]), 0, Float(s.a[1]))
            let nx = max(3, min(14, Int(s.w / 0.25))), ny = 6
            for i in 0..<nx {
                for j in 0..<ny {
                    let dx: Float = (Float(i) + 0.5) / Float(nx) - 0.5
                    let dy: Float = ((Float(j) + 0.5) / Float(ny) - 0.5) * 0.86
                    var p: SIMD3<Float> = center + axis * (dx * Float(s.w))
                    p.y += dy * Float(s.h)
                    let inHole = holes.contains { h -> Bool in
                        let ex: Double = Double(p.x) - h.c[0], ez: Double = Double(p.z) - h.c[2]
                        let along: Double = abs(ex * s.a[0] + ez * s.a[1]), up: Double = abs(Double(p.y) - h.c[1])
                        return along < h.w / 2 + 0.1 && up < h.h / 2 + 0.1
                    }
                    if inHole { continue }
                    for shot in shots {
                        let v = shot.eye - p, d = simd_length(v)
                        // план: X = x, Y = -z; знак показывает, с какой стороны стены камера
                        let side: Float = axis.z * v.x - axis.x * v.z
                        guard d > 0.4, abs(side) / d > 0.3, let c = sample(p, shot, walls) else { continue }
                        if side > 0 { left.add(c) } else { right.add(c) }
                    }
                }
            }
            return (left.median, right.median)
        }

        for i in out.walls.indices {
            let id = out.walls[i].id
            (out.walls[i].l, out.walls[i].r) = colors(input.walls[i], holes: input.items.filter { $0.parent == id })
        }
        for i in out.items.indices where out.items[i].kind != "opening" {
            (out.items[i].l, out.items[i].r) = colors(input.items[i], holes: [])
        }
        out.floor = floor(input, walls)
        return out
    }

    private func floor(_ input: ScanInput, _ walls: [Blocker]) -> [[Double]] {
        guard let level = input.walls.map({ $0.c[1] - $0.h / 2 }).min() else { return [] }
        let xs = walls.flatMap { [$0.a.x, $0.b.x] }, zs = walls.flatMap { [$0.a.y, $0.b.y] }
        guard let x0 = xs.min(), let x1 = xs.max(), let z0 = zs.min(), let z1 = zs.max() else { return [] }
        let pitch = max(0.25, sqrt((x1 - x0) * (z1 - z0) / 3000))
        var list: [[Double]] = []
        for x in stride(from: x0 + pitch / 2, to: x1, by: pitch) {
            for z in stride(from: z0 + pitch / 2, to: z1, by: pitch) {
                let p = SIMD3<Float>(x, Float(level), z)
                var sum = SIMD3<Double>(), n = 0
                for shot in shots {
                    let v = shot.eye - p
                    guard v.y / simd_length(v) > 0.25, let c = sample(p, shot, walls) else { continue }
                    sum += SIMD3(Double(c.0), Double(c.1), Double(c.2))
                    n += 1
                    if n >= 40 { break }
                }
                if n >= 3 {
                    let c = sum / Double(n)
                    list.append([Double(x), Double(z), c.x.rounded(), c.y.rounded(), c.z.rounded()])
                }
            }
        }
        return list
    }
}
