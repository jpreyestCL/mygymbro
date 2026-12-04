import Foundation
import Capacitor
import HealthKit

/// Body weight and finished workouts, shared with Apple Health.
///
/// This is the feature that makes the app worth installing rather than bookmarking: a weight
/// logged on a bathroom scale that writes to Health shows up here without being retyped, and
/// a weigh-in taken before a workout goes back the other way. A web page cannot do it at all,
/// which is also the honest answer to App Review's "why is this not just your website".
///
/// Workouts go one way only, out. A strength session saved to Health is what WHOOP, Apple
/// Fitness and the rest of the ecosystem can see: WHOOP has no public write API, but it imports
/// workouts from Health and scores strain over that window from its own heart-rate data. So
/// the app only needs to say "strength training, from here to here" — it never reads anyone's
/// heart rate, and asks for no workout READ access at all (HealthKit always lets an app query
/// the samples it wrote itself, which is all the de-duplication below needs).
///
/// Still deliberately narrow: every extra type is another permission prompt to justify and
/// another privacy disclosure to make. Ask for the things the app actually uses.
@objc(HealthPlugin)
public class HealthPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "HealthPlugin"
    public let jsName = "Health"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestAuthorization", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readBodyWeight", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "writeBodyWeight", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveWorkouts", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteWorkouts", returnType: CAPPluginReturnPromise)
    ]

    private let store = HKHealthStore()
    private var bodyMass: HKQuantityType { HKQuantityType(.bodyMass) }
    private var workoutType: HKWorkoutType { HKObjectType.workoutType() }

    /// Longest span accepted as one workout. A session left running overnight would otherwise
    /// land in Health as a 14-hour strength workout and hand WHOOP a day of bogus strain.
    private let maxWorkoutSeconds: TimeInterval = 6 * 3600

    /// Every workout write and delete runs after the previous one has finished. The app sends
    /// the same sessions from more than one place — on finish, on launch, on returning to the
    /// foreground — and two overlapping saves of one id would both pass the duplicate check
    /// before either wrote. Capacitor calls a plugin's methods on its own serial queue, which
    /// is what keeps reading and replacing `tail` here race-free.
    private var tail: Task<Void, Never>?

    private func serially(_ work: @escaping () async -> Void) {
        let previous = tail
        tail = Task {
            await previous?.value
            await work()
        }
    }

    /// Sharing status is the one HealthKit answer that is not hidden: WRITE permission can be
    /// asked about, READ permission cannot (see requestAuthorization).
    private func workoutStatus() -> String {
        switch store.authorizationStatus(for: workoutType) {
        case .sharingAuthorized: return "authorized"
        case .sharingDenied: return "denied"
        default: return "notDetermined"
        }
    }

    @objc func isAvailable(_ call: CAPPluginCall) {
        let available = HKHealthStore.isHealthDataAvailable()
        call.resolve(["available": available, "workouts": available ? workoutStatus() : "unavailable"])
    }

    /// `{ workouts: true }` asks to save workouts; anything else asks for body weight, which is
    /// what every caller before workouts existed meant. Two separate prompts on purpose: turning
    /// on workout export must not also ask to read weights the user never asked to import.
    @objc func requestAuthorization(_ call: CAPPluginCall) {
        guard HKHealthStore.isHealthDataAvailable() else {
            call.resolve(["granted": false, "reason": "unavailable"]); return
        }
        let workouts = call.getBool("workouts") ?? false
        let share: Set<HKSampleType> = workouts ? [workoutType] : [bodyMass]
        let read: Set<HKObjectType> = workouts ? [] : [bodyMass]
        store.requestAuthorization(toShare: share, read: read) { ok, err in
            if let err = err { call.reject(err.localizedDescription); return }
            if workouts {
                // Write access is knowable, so answer with it rather than with `ok`, which only
                // means the sheet was dismissed — a user who switched Workouts off still gets ok.
                let status = self.workoutStatus()
                call.resolve(["granted": status == "authorized", "workouts": status])
                return
            }
            // `ok` only means the sheet was answered. HealthKit deliberately never reveals
            // whether READ access was granted — that would leak the fact that a user has data
            // they chose not to share — so a read returning nothing is not an error, and the
            // UI must not present it as one.
            call.resolve(["granted": ok])
        }
    }

    /// Samples newest-first, as { date (ISO-8601), kg }.
    @objc func readBodyWeight(_ call: CAPPluginCall) {
        let limit = call.getInt("limit") ?? 400
        var predicate: NSPredicate?
        if let sinceISO = call.getString("since"), let since = ISO8601DateFormatter().date(from: sinceISO) {
            predicate = HKQuery.predicateForSamples(withStart: since, end: nil, options: .strictStartDate)
        }
        let sort = NSSortDescriptor(key: HKSampleSortIdentifierStartDate, ascending: false)
        let query = HKSampleQuery(sampleType: bodyMass, predicate: predicate, limit: limit, sortDescriptors: [sort]) { _, samples, err in
            if let err = err { call.reject(err.localizedDescription); return }
            let iso = ISO8601DateFormatter()
            let out: [[String: Any]] = (samples as? [HKQuantitySample] ?? []).map { s in
                [
                    "date": iso.string(from: s.startDate),
                    // Always kilograms across the bridge. The app converts for display; a unit
                    // that changes with the phone's locale would silently rewrite a log.
                    "kg": s.quantity.doubleValue(for: .gramUnit(with: .kilo)),
                    "source": s.sourceRevision.source.name
                ]
            }
            call.resolve(["samples": out])
        }
        store.execute(query)
    }

    @objc func writeBodyWeight(_ call: CAPPluginCall) {
        guard let kg = call.getDouble("kg"), kg > 0 else {
            call.reject("kg is required"); return
        }
        let when = call.getString("date").flatMap { ISO8601DateFormatter().date(from: $0) } ?? Date()
        let quantity = HKQuantity(unit: .gramUnit(with: .kilo), doubleValue: kg)
        // Marked as entered by hand, because it was. Health treats typed and measured values
        // differently in its own charts, and claiming otherwise would pollute the user's data.
        let sample = HKQuantitySample(
            type: bodyMass, quantity: quantity, start: when, end: when,
            metadata: [HKMetadataKeyWasUserEntered: true]
        )
        store.save(sample) { ok, err in
            if let err = err { call.reject(err.localizedDescription); return }
            call.resolve(["saved": ok])
        }
    }

    /// Saves finished sessions as strength-training workouts.
    ///
    /// Input `{ workouts: [{ id, start, end, name, kind }] }`, times as ISO-8601, `kind` either
    /// "strength" (the default) or "cardio" for a session of only cardio exercises — a rowing
    /// session must not reach WHOOP labelled as weight training. Each comes back as
    /// `{ id, status }` with status `saved`, `exists`, `invalid` or `error`, so the caller can
    /// tell a retry-worthy failure from one that will never succeed.
    ///
    /// Idempotent by design: the app's workout id goes into HKMetadataKeyExternalUUID, and a
    /// workout this app already wrote with that id is skipped. That is what makes it safe to
    /// re-send the last 30 days whenever the app opens, which is how a save that failed, or a
    /// workout finished on the web, still gets there — without stacking duplicate sessions in
    /// Health, and in WHOOP, which would score each copy as its own strain. The same id also
    /// goes in as HKMetadataKeySyncIdentifier, so HealthKit itself refuses a second copy should
    /// the check ever be bypassed.
    @objc func saveWorkouts(_ call: CAPPluginCall) {
        guard HKHealthStore.isHealthDataAvailable() else {
            call.resolve(["denied": true, "reason": "unavailable", "results": []]); return
        }
        guard store.authorizationStatus(for: workoutType) == .sharingAuthorized else {
            // Never prompt from here: this runs when a workout is finished, and a permission
            // sheet over the summary screen is the wrong moment. The settings toggle asks.
            call.resolve(["denied": true, "reason": workoutStatus(), "results": []]); return
        }
        let items = call.getArray("workouts", JSObject.self) ?? []
        serially {
            var results: [[String: Any]] = []
            for item in items {
                let id = item["id"] as? String ?? ""
                results.append(["id": id, "status": await self.save(item)])
            }
            let counts = Dictionary(grouping: results.compactMap { $0["status"] as? String }, by: { $0 }).mapValues(\.count)
            CAPLog.print("HealthPlugin.saveWorkouts: \(counts)")
            call.resolve(["denied": false, "results": results])
        }
    }

    /// Removes the workouts this app saved under these ids — a session deleted from the log
    /// must stop counting in Health, and in the strain WHOOP derived from it. Only this app's
    /// own samples can match: HealthKit never lets an app delete another source's data.
    @objc func deleteWorkouts(_ call: CAPPluginCall) {
        let ids = (call.getArray("ids", String.self) ?? []).filter { !$0.isEmpty }
        guard HKHealthStore.isHealthDataAvailable(), !ids.isEmpty,
              store.authorizationStatus(for: workoutType) == .sharingAuthorized
        else { call.resolve(["deleted": 0]); return }
        let predicate = NSCompoundPredicate(andPredicateWithSubpredicates: [
            HKQuery.predicateForObjects(from: HKSource.default()),
            HKQuery.predicateForObjects(withMetadataKey: HKMetadataKeyExternalUUID, allowedValues: ids)
        ])
        serially {
            do {
                let n = try await self.store.deleteObjects(of: self.workoutType, predicate: predicate)
                call.resolve(["deleted": n])
            } catch {
                CAPLog.print("HealthPlugin.deleteWorkouts: \(error.localizedDescription)")
                call.resolve(["deleted": 0, "error": error.localizedDescription])
            }
        }
    }

    private func save(_ item: JSObject) async -> String {
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        func date(_ key: String) -> Date? {
            guard let s = item[key] as? String else { return nil }
            return iso.date(from: s) ?? plain.date(from: s)
        }
        guard let id = item["id"] as? String, !id.isEmpty,
              let start = date("start"), let end = date("end"),
              end > start, end.timeIntervalSince(start) <= maxWorkoutSeconds,
              end <= Date().addingTimeInterval(300)
        else { return "invalid" }

        do {
            if await alreadySaved(id) { return "exists" }

            let config = HKWorkoutConfiguration()
            config.activityType = (item["kind"] as? String) == "cardio" ? .mixedCardio : .traditionalStrengthTraining
            config.locationType = .indoor
            let builder = HKWorkoutBuilder(healthStore: store, configuration: config, device: .local())
            try await builder.beginCollection(at: start)
            var metadata: [String: Any] = [
                HKMetadataKeyExternalUUID: id,
                HKMetadataKeySyncIdentifier: id,
                HKMetadataKeySyncVersion: 1,
                HKMetadataKeyIndoorWorkout: true
            ]
            // Health has no title field for a workout; the routine name rides along as custom
            // metadata so it is at least recoverable by anything that reads the sample.
            if let name = item["name"] as? String, !name.isEmpty { metadata["MyGymBroRoutine"] = name }
            try await builder.addMetadata(metadata)
            try await builder.endCollection(at: end)
            guard try await builder.finishWorkout() != nil else { return "error" }
            return "saved"
        } catch {
            CAPLog.print("HealthPlugin.saveWorkouts: \(error.localizedDescription)")
            return "error"
        }
    }

    /// Whether this app already wrote a workout carrying this id. Needs no read permission:
    /// HealthKit always returns an app's own samples to it. A query that fails counts as "not
    /// saved" rather than failing the save — the sync identifier is the backstop then.
    private func alreadySaved(_ id: String) async -> Bool {
        let predicate = NSCompoundPredicate(andPredicateWithSubpredicates: [
            HKQuery.predicateForObjects(from: HKSource.default()),
            HKQuery.predicateForObjects(withMetadataKey: HKMetadataKeyExternalUUID, allowedValues: [id])
        ])
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.workout(predicate)],
            sortDescriptors: [],
            limit: 1
        )
        do {
            return !(try await descriptor.result(for: store)).isEmpty
        } catch {
            CAPLog.print("HealthPlugin.alreadySaved: \(error.localizedDescription)")
            return false
        }
    }
}
