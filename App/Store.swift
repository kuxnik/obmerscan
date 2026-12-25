import Foundation

struct RoomFile: Identifiable, Hashable {
    var id: String          // имя папки
    var name: String
    var date: Date
}

/// Каждая комната — папка в «Файлах»: room.json, исходный scan.json, scan.usdz, DXF.
@MainActor
final class Store: ObservableObject {
    @Published var rooms: [RoomFile] = []
    private let fm = FileManager.default

    private var root: URL { fm.urls(for: .documentDirectory, in: .userDomainMask)[0] }
    func folder(_ id: String) -> URL { root.appendingPathComponent(id, isDirectory: true) }
    private func modelURL(_ id: String) -> URL { folder(id).appendingPathComponent("room.json") }

    init() { reload() }

    func reload() {
        let dirs = (try? fm.contentsOfDirectory(atPath: root.path)) ?? []
        rooms = dirs.compactMap { id -> RoomFile? in
            guard let model = try? load(id) else { return nil }
            let attrs = try? fm.attributesOfItem(atPath: modelURL(id).path)
            return RoomFile(id: id, name: model.name, date: (attrs?[.modificationDate] as? Date) ?? .distantPast)
        }
        .sorted { $0.date > $1.date }
    }

    func load(_ id: String) throws -> RoomModel {
        try JSONDecoder().decode(RoomModel.self, from: Data(contentsOf: modelURL(id)))
    }

    func save(_ model: RoomModel, id: String) throws {
        try fm.createDirectory(at: folder(id), withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try encoder.encode(model).write(to: modelURL(id), options: .atomic)
    }

    /// Создаёт комнаты из одного скана; исходный скан и 3D-модель копируются к каждой.
    func create(_ models: [RoomModel], scan: ScanInput?, usdz: URL?) throws -> [RoomFile] {
        var made: [RoomFile] = []
        for model in models { made.append(try createOne(model, scan: scan, usdz: usdz)) }
        reload()
        return made
    }

    private func createOne(_ model: RoomModel, scan: ScanInput?, usdz: URL?) throws -> RoomFile {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.dateFormat = "yyyy-MM-dd_HH-mm-ss"
        let base = "room_" + format.string(from: Date())
        var id = base, n = 1
        while fm.fileExists(atPath: folder(id).path) { n += 1; id = base + "_\(n)" }
        try save(model, id: id)
        if let scan {
            try? JSONEncoder().encode(scan).write(to: folder(id).appendingPathComponent("scan.json"))
        }
        if let usdz {
            try? fm.copyItem(at: usdz, to: folder(id).appendingPathComponent("scan.usdz"))
        }
        return RoomFile(id: id, name: model.name, date: Date())
    }

    /// Скан, по которому план не построился: остаётся в «Файлах» для разбора.
    func keepFailed(_ scan: ScanInput) {
        try? JSONEncoder().encode(scan).write(to: root.appendingPathComponent("failed-scan.json"))
    }

    func scan(_ id: String) -> ScanInput? {
        guard let data = try? Data(contentsOf: folder(id).appendingPathComponent("scan.json")) else { return nil }
        return try? JSONDecoder().decode(ScanInput.self, from: data)
    }

    func usdz(_ id: String) -> URL? {
        let url = folder(id).appendingPathComponent("scan.usdz")
        return fm.fileExists(atPath: url.path) ? url : nil
    }

    func exportDXF(_ model: RoomModel, id: String) throws -> URL {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: " _-"))
        let safe = String(String.UnicodeScalarView(model.name.unicodeScalars.filter { allowed.contains($0) }))
            .trimmingCharacters(in: .whitespaces)
        let url = folder(id).appendingPathComponent("Обмер " + (safe.isEmpty ? "комната" : safe) + ".dxf")
        try Core.shared.dxf(model).write(to: url, options: .atomic)
        return url
    }

    func delete(_ id: String) {
        try? fm.removeItem(at: folder(id))
        reload()
    }
}
