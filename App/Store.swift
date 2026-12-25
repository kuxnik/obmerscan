import Foundation

enum Floors {
    static let all = [0, 1, 2, 3, 4, 5, 99]
    static func name(_ n: Int) -> String {
        switch n {
        case 0: return "Подвал"
        case 99: return "Мансарда"
        default: return "\(n) этаж"
        }
    }
}

struct RoomFile: Identifiable, Hashable {
    var id: String          // имя папки
    var name: String
    var date: Date
    var object: String
    var floor: Int
    var outside: Bool
    var area: Double
}

/// Дом, квартира, театр: внутри — комнаты по этажам, снаружи — обходы, плюс крыша.
struct ObjectInfo: Codable, Identifiable, Hashable {
    var id: String
    var name: String
}

/// Каждый обмер — папка в «Файлах»: room.json, исходный scan.json, scan.usdz, DXF.
@MainActor
final class Store: ObservableObject {
    @Published var rooms: [RoomFile] = []
    @Published var objects: [ObjectInfo] = []
    @Published var icons: [String: [IconPoly]] = [:]     // по id комнаты и объекта
    private let fm = FileManager.default

    private var root: URL { fm.urls(for: .documentDirectory, in: .userDomainMask)[0] }
    private var objectsURL: URL { root.appendingPathComponent("objects.json") }
    private func roofURL(_ object: String) -> URL { root.appendingPathComponent("roof_\(object).json") }
    func folder(_ id: String) -> URL { root.appendingPathComponent(id, isDirectory: true) }
    private func modelURL(_ id: String) -> URL { folder(id).appendingPathComponent("room.json") }

    init() {
        if let data = try? Data(contentsOf: objectsURL), let list = try? JSONDecoder().decode([ObjectInfo].self, from: data) {
            objects = list
        }
        reload()
    }

    func reload() {
        let dirs = (try? fm.contentsOfDirectory(atPath: root.path)) ?? []
        var found: [(String, RoomModel, Date)] = []
        for id in dirs {
            guard let model = try? load(id) else { continue }
            let attrs = try? fm.attributesOfItem(atPath: modelURL(id).path)
            found.append((id, model, (attrs?[.modificationDate] as? Date) ?? .distantPast))
        }
        // комнаты из версий без объектов попадают в первый объект
        let known = Set(objects.map(\.id))
        if found.contains(where: { !known.contains($0.1.object ?? "") }) && objects.isEmpty {
            _ = try? addObject("Мой объект")
        }
        let home = objects.first?.id ?? ""
        rooms = found.map { id, model, date in
            let object = objects.contains { $0.id == model.object } ? model.object ?? home : home
            return RoomFile(id: id, name: model.name, date: date, object: object, floor: model.floor ?? 1,
                            outside: model.isOutside, area: (try? Core.shared.plan(model).area) ?? 0)
        }
        .sorted { $0.id < $1.id }
        var made: [String: [IconPoly]] = [:]
        for (id, model, _) in found { made[id] = try? Core.shared.icon(Self.single(model, mode: "top")) }
        for object in objects { made[object.id] = icon(object) }
        icons = made
    }

    static func single(_ model: RoomModel, mode: String = "iso") -> BuildingFile {
        var file = BuildingFile(name: model.name, mode: mode)
        if model.isOutside { file.outside = [model] } else { file.floors = [FloorSheet(name: Floors.name(model.floor ?? 1), rooms: [model])] }
        return file
    }

    /// Макет самого большого этажа, а без комнат — дом снаружи с крышей.
    private func icon(_ object: ObjectInfo) -> [IconPoly]? {
        guard var file = try? building(object) else { return nil }
        func total(_ floor: FloorSheet) -> Double {
            rooms.filter { $0.object == object.id && !$0.outside && Floors.name($0.floor) == floor.name }.reduce(0) { $0 + $1.area }
        }
        if let best = file.floors.max(by: { total($0) < total($1) }) {
            file.floors = [best]
            file.outside = []
        }
        return try? Core.shared.icon(file)
    }

    func building(_ object: ObjectInfo) throws -> BuildingFile {
        let own = rooms.filter { $0.object == object.id }
        let date = DateFormatter()
        date.dateFormat = "dd.MM.yyyy"
        let floors = try Floors.all.compactMap { n -> FloorSheet? in
            let list = own.filter { !$0.outside && $0.floor == n }
            return list.isEmpty ? nil : FloorSheet(name: Floors.name(n), rooms: try list.map { try load($0.id) })
        }
        return BuildingFile(name: object.name, date: date.string(from: Date()), floors: floors,
                            outside: try own.filter(\.outside).map { try load($0.id) }, roof: roof(object.id))
    }

    // MARK: объекты

    private func saveObjects() throws {
        try JSONEncoder().encode(objects).write(to: objectsURL, options: .atomic)
    }

    func addObject(_ name: String) throws -> ObjectInfo {
        let object = ObjectInfo(id: UUID().uuidString, name: name)
        objects.append(object)
        try saveObjects()
        return object
    }

    func renameObject(_ id: String, to name: String) throws {
        guard let i = objects.firstIndex(where: { $0.id == id }) else { return }
        objects[i].name = name
        try saveObjects()
    }

    func deleteObject(_ id: String) {
        for room in rooms where room.object == id { try? fm.removeItem(at: folder(room.id)) }
        try? fm.removeItem(at: roofURL(id))
        objects.removeAll { $0.id == id }
        try? saveObjects()
        reload()
    }

    func roof(_ object: String) -> RoofModel? {
        guard let data = try? Data(contentsOf: roofURL(object)) else { return nil }
        return try? JSONDecoder().decode(RoofModel.self, from: data)
    }

    func saveRoof(_ roof: RoofModel, object: String) throws {
        try JSONEncoder().encode(roof).write(to: roofURL(object), options: .atomic)
    }

    // MARK: обмеры

    func load(_ id: String) throws -> RoomModel {
        var model = try JSONDecoder().decode(RoomModel.self, from: Data(contentsOf: modelURL(id)))
        model.rid = id
        return model
    }

    func save(_ model: RoomModel, id: String) throws {
        try fm.createDirectory(at: folder(id), withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try encoder.encode(model).write(to: modelURL(id), options: .atomic)
    }

    /// Создаёт обмеры из одного скана; исходный скан и 3D-модель копируются к каждому.
    func create(_ models: [RoomModel], object: String, floor: Int?, scan: ScanInput?, usdz: URL?) throws -> [RoomFile] {
        var ids: [String] = []
        for var model in models {
            model.object = object
            model.floor = floor
            ids.append(try createOne(model, scan: scan, usdz: usdz))
        }
        reload()
        return rooms.filter { ids.contains($0.id) }
    }

    private func createOne(_ model: RoomModel, scan: ScanInput?, usdz: URL?) throws -> String {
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
        return id
    }

    /// Скан, по которому план не построился: остаётся в «Файлах» для разбора.
    func keepFailed<T: Encodable>(_ scan: T) {
        try? JSONEncoder().encode(scan).write(to: root.appendingPathComponent("failed-scan.json"))
    }

    func scan(_ id: String) -> ScanInput? {
        guard let data = try? Data(contentsOf: folder(id).appendingPathComponent("scan.json")) else { return nil }
        return try? JSONDecoder().decode(ScanInput.self, from: data)
    }

    /// Комнаты, снятые одним сканом с этой (вместе с ней самой).
    private func siblings(_ id: String, _ object: String) -> [String] {
        // сравниваются стены, а не байты файла: порядок полей в JSON у копий разный
        guard let mine = scan(id)?.walls else { return [] }
        return rooms.filter { $0.object == object && !$0.outside && ($0.id == id || scan($0.id)?.walls == mine) }.map(\.id)
    }

    /// Строит планы из скана заново на месте старых. Возвращает, сколько комнат стало.
    @discardableResult
    func refresh(_ room: RoomFile) throws -> Int {
        guard let scan = scan(room.id) else { throw CoreError(text: "У комнаты «\(room.name)» нет исходного скана.") }
        let old = siblings(room.id, room.object)
        // из копий одной комнаты выбирается та, где больше ручной работы
        func work(_ m: RoomModel) -> Int {
            var n: Int = m.joins?.count ?? 0
            for w in m.walls {
                if w.meas != nil { n += 1 }
                if w.t != nil { n += 1 }
            }
            for o in m.openings where o.checked { n += 1 }
            if m.height.meas != nil { n += 1 }
            return n
        }
        var before: [RoomModel] = try old.map { try load($0) }
        before.sort { work($0) > work($1) }
        let models = try Core.shared.models(from: scan, old: before)
        for var model in models {
            if let id = model.rid, old.contains(id) {
                try save(model, id: id)
            } else {
                model.object = room.object
                model.floor = room.floor
                _ = try createOne(model, scan: scan, usdz: usdz(room.id))
            }
        }
        let kept = Set(models.compactMap(\.rid))
        for id in old where !kept.contains(id) { try? fm.removeItem(at: folder(id)) }
        reload()
        return models.count
    }

    /// Обновить все сканы этажа.
    func refreshFloor(_ object: ObjectInfo, floor: Int) throws -> Int {
        var done: Set<String> = [], count = 0
        for room in rooms where room.object == object.id && !room.outside && room.floor == floor {
            guard !done.contains(room.id), scan(room.id) != nil else { continue }
            done.formUnion(siblings(room.id, object.id))
            count += try refresh(room)
        }
        if count == 0 { throw CoreError(text: "На этом этаже нет комнат с исходным сканом.") }
        return count
    }

    func usdz(_ id: String) -> URL? {
        let url = folder(id).appendingPathComponent("scan.usdz")
        return fm.fileExists(atPath: url.path) ? url : nil
    }

    func delete(_ id: String) {
        try? fm.removeItem(at: folder(id))
        reload()
    }

    // MARK: DXF

    private func write(_ data: Data, name: String, ext: String = "dxf", to dir: URL) throws -> URL {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: " _-"))
        let safe = String(String.UnicodeScalarView(name.unicodeScalars.filter { allowed.contains($0) }))
            .trimmingCharacters(in: .whitespaces)
        let url = dir.appendingPathComponent("Обмер " + (safe.isEmpty ? "без имени" : safe) + "." + ext)
        try data.write(to: url, options: .atomic)
        return url
    }

    func exportDXF(_ model: RoomModel, id: String) throws -> URL {
        try write(Core.shared.dxf(model), name: model.name, to: folder(id))
    }

    func exportFloor(_ object: ObjectInfo, floor: Int) throws -> URL {
        let list = rooms.filter { $0.object == object.id && !$0.outside && $0.floor == floor }
        let sheet = FloorSheet(name: Floors.name(floor), rooms: try list.map { try load($0.id) })
        return try write(Core.shared.dxf(sheet), name: object.name + " " + Floors.name(floor), to: root)
    }

    /// Все комнаты объекта по этажам одной моделью для ArchiCAD.
    func floorPlan(_ object: ObjectInfo, floor: Int) throws -> FloorPlan {
        let list = rooms.filter { $0.object == object.id && !$0.outside && $0.floor == floor }
        return try Core.shared.floor(FloorSheet(name: Floors.name(floor), rooms: try list.map { try load($0.id) }))
    }

    func change(_ id: String, _ body: (inout RoomModel) -> Void) throws {
        var model = try load(id)
        body(&model)
        try save(model, id: id)
        reload()
    }

    func exportIFC(_ object: ObjectInfo) throws -> URL {
        return try write(Core.shared.ifc(BuildingSheet(name: object.name, floors: try building(object).floors)), name: object.name, ext: "ifc", to: root)
    }

    func exportPDF(_ object: ObjectInfo, pick: PdfPick) throws -> URL {
        var file = try building(object)
        file.pick = pick
        return try write(PdfWriter.data(Core.shared.pages(file)), name: object.name, ext: "pdf", to: root)
    }

    func exportPDF(_ model: RoomModel, id: String, sides: Bool) throws -> URL {
        var file = Self.single(model)
        file.pick = PdfPick(floor: false, rooms: [id], walls: sides ? [id] : [], outside: true, facades: sides)
        file.name = objects.first { $0.id == model.object }?.name ?? model.name
        let date = DateFormatter()
        date.dateFormat = "dd.MM.yyyy"
        file.date = date.string(from: Date())
        return try write(PdfWriter.data(Core.shared.pages(file)), name: model.name, ext: "pdf", to: folder(id))
    }

    func exportRoof(_ roof: RoofModel, object: ObjectInfo) throws -> URL {
        var named = roof
        named.name = object.name
        return try write(Core.shared.dxf(named), name: object.name + " крыша", to: root)
    }
}
