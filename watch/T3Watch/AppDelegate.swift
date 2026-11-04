import UserNotifications
import WatchKit

enum NotificationIDs {
    static let categoryApprove = "T3_APPROVAL"
    static let categoryReview = "T3_APPROVAL_REVIEW"
    static let actionApprove = "APPROVE"
    static let actionDecline = "DECLINE"
}

final class AppDelegate: NSObject, WKApplicationDelegate, UNUserNotificationCenterDelegate {
    func applicationDidFinishLaunching() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        let approve = UNNotificationAction(
            identifier: NotificationIDs.actionApprove, title: "Approve", options: [.authenticationRequired]
        )
        let decline = UNNotificationAction(
            identifier: NotificationIDs.actionDecline, title: "Decline", options: [.destructive]
        )
        center.setNotificationCategories([
            UNNotificationCategory(identifier: NotificationIDs.categoryApprove, actions: [approve, decline], intentIdentifiers: []),
            // Used when the notification can't show the whole request. Tapping it opens the full review.
            UNNotificationCategory(identifier: NotificationIDs.categoryReview, actions: [decline], intentIdentifiers: []),
        ])
        #if DEBUG
        // UI tests can't answer the system permission alert.
        if CommandLine.arguments.contains("--ui-test-reset") { return }
        #endif
        center.requestAuthorization(options: [.alert, .sound]) { granted, _ in
            guard granted else { return }
            DispatchQueue.main.async { WKApplication.shared().registerForRemoteNotifications() }
        }
    }

    func didRegisterForRemoteNotifications(withDeviceToken deviceToken: Data) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        Task { await AppModel.shared.setPushToken(hex) }
    }

    func didFailToRegisterForRemoteNotificationsWithError(_ error: Error) {
        NSLog("T3Watch push registration failed: %@", error.localizedDescription)
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        await AppModel.shared.refresh()
        return [.banner, .sound]
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse
    ) async {
        let info = response.notification.request.content.userInfo
        guard let threadId = info["threadId"] as? String else { return }
        guard let requestId = info["requestId"] as? String else {
            return
        }
        let kind: RequestRoute.Kind = info["requestKind"] as? String == "question" ? .question : .approval
        let route = RequestRoute(threadId: threadId, requestId: requestId, kind: kind)

        switch response.actionIdentifier {
        case NotificationIDs.actionApprove:
            await answer(route, .accept)
        case NotificationIDs.actionDecline:
            await answer(route, .decline)
        case UNNotificationDefaultActionIdentifier:
            await MainActor.run { AppModel.shared.activeSheet = .request(route) }
        default:
            break
        }
    }

    private func answer(_ route: RequestRoute, _ decision: Decision) async {
        do {
            try await AppModel.shared.respond(route: route, decision: decision)
        } catch let error as HelperError where error.isNotPending {
            await tell("Already answered", "That request is no longer waiting.")
        } catch {
            // Never let a failed answer look like it worked: the agent is still blocked.
            await tell("Answer not sent", error.localizedDescription)
        }
    }

    private func tell(_ title: String, _ body: String) async {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
        try? await UNUserNotificationCenter.current().add(request)
    }
}
