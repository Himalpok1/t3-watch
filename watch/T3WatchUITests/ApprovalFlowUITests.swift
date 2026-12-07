import XCTest

/// Runs against `helper/src/demo.ts`, which serves fake threads. Set TEST_RUNNER_PAIR_CODE to its code.
final class ApprovalFlowUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// SwiftUI merges a row button into one accessibility element, so match on its label.
    private func row(_ app: XCUIApplication, _ title: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
    }

    /// Watch lists only expose rows that are on screen, so a row may need scrolling to.
    private func scrollTo(_ element: XCUIElement, in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
        // swipeUp flings from one end of the list to the other, skipping every row in between,
        // so step with short drags, and sweep back in case the row is above us.
        for up in [true, false] {
            for _ in 0 ..< 10 {
                if element.waitForExistence(timeout: 0.5) { return }
                drag(app, up: up)
            }
        }
        XCTFail("Couldn't scroll to \(element):\n\(app.debugDescription)", file: file, line: line)
    }

    /// Scroll views expose their whole content, including what's off screen, where a tap would miss.
    private func bringOnScreen(_ element: XCUIElement, in app: XCUIApplication) {
        let visibleBottom = app.frame.maxY - 8
        for _ in 0 ..< 8 where element.frame.maxY > visibleBottom {
            drag(app, up: true)
        }
    }

    private func drag(_ app: XCUIApplication, up: Bool) {
        let low = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75))
        let high = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
        // Holding before moving is what stops it being treated as a fling.
        if up { low.press(forDuration: 0.1, thenDragTo: high) } else { high.press(forDuration: 0.1, thenDragTo: low) }
    }

    /// The sheet hides the list, so "gone" only means something once the list is back.
    private func assertGoneFromList(_ element: XCUIElement, in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
        scrollToTop(app)
        XCTAssertTrue(app.staticTexts["T3 Code"].waitForExistence(timeout: 15), "List didn't come back", file: file, line: line)
        XCTAssertFalse(element.exists, "Row still asks for an answer", file: file, line: line)
    }

    /// A sheet's X is the only way out, and it has no stable name across watchOS versions.
    private func close(_ app: XCUIApplication) {
        let back = app.buttons["BackButton"].firstMatch
        let dismiss = app.buttons["Close"].firstMatch
        if back.exists { back.tap() } else if dismiss.exists { dismiss.tap() } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.16, dy: 0.13)).tap()
        }
        XCTAssertTrue(app.staticTexts["T3 Code"].waitForExistence(timeout: 10), "Sheet didn't close:\n\(app.debugDescription)")
    }

    /// "Add project" is the first row of a list that may have scrolled.
    private func scrollToAddProject(_ add: XCUIElement, in app: XCUIApplication) {
        for _ in 0 ..< 4 where !add.waitForExistence(timeout: 1) {
            app.swipeDown()
        }
    }

    private func scrollToTop(_ app: XCUIApplication) {
        // The title stays on screen as a small header while scrolled, so it can't tell us we're at the top.
        let newThread = app.buttons["New thread"].firstMatch
        for _ in 0 ..< 3 where !newThread.waitForExistence(timeout: 0.5) {
            app.swipeDown()
        }
    }

    /// Every complication state, since a test can't reach the watch face itself.
    func testComplicationGallery() {
        let app = XCUIApplication()
        app.launchArguments = ["--complication-gallery"]
        app.launch()
        XCTAssertTrue(app.staticTexts["needs"].waitForExistence(timeout: 15))
        // A screenshot taken straight away catches the launch animation.
        Thread.sleep(forTimeInterval: 3)
        for name in ["needs", "running", "failed", "clear", "offline", "stale", "unpaired"] {
            let row = app.staticTexts[name]
            XCTAssertTrue(row.exists, "Missing state \(name)")
            bringOnScreen(row, in: app)
            shot("complication-\(name)")
        }
    }

    func testPairApproveAndBlockedRequest() throws {
        let code = try XCTUnwrap(ProcessInfo.processInfo.environment["PAIR_CODE"], "PAIR_CODE missing")
        let app = XCUIApplication()
        app.launchArguments = ["--ui-test-reset"]
        app.launchEnvironment["UI_TEST_DRAFT"] = "Add a retry to the upload"
        app.launchEnvironment["UI_TEST_PROJECT_NAME"] = "Holiday site"
        app.launchEnvironment["UI_TEST_REPO"] = "pingdotgg slash t3code"
        app.launch()

        // Pair.
        XCTAssertTrue(app.buttons["1"].waitForExistence(timeout: 15))
        shot("1-pairing")
        // Taps during the launch animation are dropped, and no person is that fast.
        Thread.sleep(forTimeInterval: 3)
        for digit in code {
            app.buttons[String(digit)].tap()
            Thread.sleep(forTimeInterval: 0.3)
        }

        // The list orders what needs you first.
        let approvalRow = row(app, "Needs approval, Fix flaky login test")
        guard approvalRow.waitForExistence(timeout: 15) else {
            shot("failed-after-pairing")
            XCTFail("Thread list did not appear:\n\(app.debugDescription)")
            return
        }
        shot("2-threads")

        // A reviewable command needs a second tap to approve.
        approvalRow.tap()
        XCTAssertTrue(app.staticTexts["npm test -- auth/login.test.ts"].waitForExistence(timeout: 10))
        shot("3-approval")
        app.buttons["Approve"].firstMatch.tap()
        let confirm = app.buttons["Approve"].firstMatch
        XCTAssertTrue(app.staticTexts["Run this command?"].waitForExistence(timeout: 5))
        shot("4-confirm")
        confirm.tap()

        // Answered: the row stops asking for approval.
        let blockedRow = row(app, "Needs approval, Clean up old builds")
        assertGoneFromList(approvalRow, in: app)
        shot("5-after-approve")

        // A provider safety check can only be declined here.
        scrollTo(blockedRow, in: app)
        blockedRow.tap()
        XCTAssertTrue(app.staticTexts["rm -rf ./build/*"].waitForExistence(timeout: 10))
        let decline = app.buttons["Decline"].firstMatch
        XCTAssertTrue(decline.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Approve"].exists, "A safety check must not offer Approve")
        shot("6-blocked")
        decline.tap()
        assertGoneFromList(blockedRow, in: app)
        shot("7-after-decline")

        // Questions go one at a time, then a review step before anything is sent.
        let questionRow = row(app, "Question, Pick a database")
        scrollTo(questionRow, in: app)
        questionRow.tap()
        XCTAssertTrue(app.staticTexts["Which database should I use?"].waitForExistence(timeout: 10))
        shot("8-question")
        let postgres = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Postgres")).firstMatch
        postgres.tap()
        XCTAssertTrue(app.staticTexts["Add migrations now?"].waitForExistence(timeout: 5))
        app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Later")).firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Send these answers?"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Postgres"].exists)
        XCTAssertTrue(app.staticTexts["Later"].exists)
        shot("9-question-review")
        app.buttons["Send"].tap()
        assertGoneFromList(questionRow, in: app)

        // Multiple choice stays on the phone, with Stop as the way out.
        let multiRow = row(app, "Question, Choose features")
        scrollTo(multiRow, in: app)
        multiRow.tap()
        XCTAssertTrue(app.staticTexts["Which features should I include?"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Search")).firstMatch.exists)
        shot("10-question-blocked")
        let stopFromQuestion = app.buttons["Stop thread"].firstMatch
        XCTAssertTrue(stopFromQuestion.waitForExistence(timeout: 5))
        stopFromQuestion.tap()
        XCTAssertTrue(app.staticTexts["Stop this thread and any subtasks?"].waitForExistence(timeout: 5))
        shot("11-stop-confirm")
        app.buttons["Stop"].firstMatch.tap()
        assertGoneFromList(multiRow, in: app)

        // A running thread opens to its Stop button.
        let runningRow = row(app, "Refactor the settings page")
        scrollTo(runningRow, in: app)
        runningRow.tap()
        let stop = app.buttons["Stop thread"].firstMatch
        XCTAssertTrue(stop.waitForExistence(timeout: 5))
        shot("12-running")
        stop.tap()
        XCTAssertTrue(app.staticTexts["Stop this thread and any subtasks?"].waitForExistence(timeout: 5))
        app.buttons["Stop"].firstMatch.tap()
        let stoppedRow = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Stopped")).firstMatch
        scrollTo(stoppedRow, in: app)
        shot("13-after-stop")

        // Any thread opens: a finished one shows its message, and nothing to stop.
        let doneRow = row(app, "Done, Write release notes")
        scrollTo(doneRow, in: app)
        doneRow.tap()
        XCTAssertTrue(app.staticTexts["Release notes are in CHANGELOG.md."].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["Stop thread"].exists)
        shot("14-thread-detail")
        close(app)

        // Reply: the transcript and a full-access warning show before anything is sent.
        let chatRow = row(app, "Done, Plan the billing migration")
        scrollTo(chatRow, in: app)
        chatRow.tap()
        XCTAssertTrue(app.staticTexts["The migration plan is ready for review."].waitForExistence(timeout: 10))
        let reply = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Reply")).firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 5))
        shot("15-thread-actions")
        reply.tap()
        XCTAssertTrue(app.staticTexts["Add a retry to the upload"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "without asking")).firstMatch.exists)
        shot("16-reply-review")
        app.buttons["Send"].firstMatch.tap()

        // Back on the thread, change model within the same provider.
        let modelRow = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Claude Opus")).firstMatch
        XCTAssertTrue(modelRow.waitForExistence(timeout: 10), "No model row:\n\(app.debugDescription)")
        modelRow.tap()
        let haiku = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Claude Haiku")).firstMatch
        XCTAssertTrue(haiku.waitForExistence(timeout: 10))
        shot("17-model-list")
        haiku.tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Claude Haiku")).firstMatch.waitForExistence(timeout: 10))

        // A different provider is a handoff, so it asks first.
        app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Claude Haiku")).firstMatch.tap()
        let codex = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "GPT Sol")).firstMatch
        scrollTo(codex, in: app)
        codex.tap()
        let switchButton = app.buttons["Switch"].firstMatch
        XCTAssertTrue(switchButton.waitForExistence(timeout: 5))
        shot("18-switch-confirm")
        switchButton.tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "GPT Sol")).firstMatch.waitForExistence(timeout: 10))

        // Lowering access is one tap, and the screen says a running turn keeps what it has.
        let accessRow = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Access")).firstMatch
        bringOnScreen(accessRow, in: app)
        accessRow.tap()
        let supervised = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Supervised")).firstMatch
        XCTAssertTrue(supervised.waitForExistence(timeout: 10), "No access list:\n\(app.debugDescription)")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "keeps its current access")).firstMatch.exists)
        shot("18b-access-list")
        supervised.tap()
        let supervisedRow = app.buttons.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "Access", "Supervised")).firstMatch
        XCTAssertTrue(supervisedRow.waitForExistence(timeout: 10), "Access didn't change:\n\(app.debugDescription)")
        shot("18c-access-lowered")

        // Raising it asks first, and says what the mode allows.
        bringOnScreen(supervisedRow, in: app)
        supervisedRow.tap()
        let full = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Full access")).firstMatch
        scrollTo(full, in: app)
        full.tap()
        let raise = app.buttons["Change access"].firstMatch
        XCTAssertTrue(raise.waitForExistence(timeout: 5), "No confirmation:\n\(app.debugDescription)")
        shot("18d-access-confirm")
        raise.tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "Access", "Full access")).firstMatch.waitForExistence(timeout: 10), "Access didn't rise:\n\(app.debugDescription)")
        close(app)

        // Usage: every enabled provider's limits, with a note when a reading is suspect.
        scrollToTop(app)
        let usage = app.buttons["Usage"].firstMatch
        XCTAssertTrue(usage.waitForExistence(timeout: 5))
        usage.tap()
        XCTAssertTrue(app.staticTexts["92% used"].waitForExistence(timeout: 15), "No usage:\n\(app.debugDescription)")
        shot("18e-usage")
        let shared = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Couldn't refresh")).firstMatch
        scrollTo(shared, in: app)
        shot("18f-usage-note")
        close(app)

        // New thread: project, prompt, then model and access together before starting.
        let newThread = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "New thread")).firstMatch
        scrollToTop(app)
        XCTAssertTrue(newThread.exists, "New thread row not found:\n\(app.debugDescription)")
        shot("19-list-with-new-thread")
        newThread.tap()
        // Two devices are connected, so it asks which one first.
        // Exact names: thread rows behind the sheet mention the device too.
        let linux = app.buttons["Linux box"].firstMatch
        XCTAssertTrue(linux.waitForExistence(timeout: 10), "No device picker:\n\(app.debugDescription)")
        shot("19b-device-picker")
        linux.tap()
        let project = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Billing API")).firstMatch
        XCTAssertTrue(project.waitForExistence(timeout: 10))
        shot("20-projects")
        project.tap()
        XCTAssertTrue(app.staticTexts["Add a retry to the upload"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "without asking")).firstMatch.exists, "Defaults to the user's T3 mode")
        shot("21-new-thread-review")
        let toggle = app.switches["Full access"].firstMatch
        bringOnScreen(toggle, in: app)
        toggle.tap()
        let asks = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Asks you")).firstMatch
        XCTAssertTrue(asks.waitForExistence(timeout: 5))
        shot("22-new-thread-approval-mode")
        let start = app.buttons["Start"].firstMatch
        bringOnScreen(start, in: app)
        start.tap()
        XCTAssertTrue(app.staticTexts["T3 Code"].waitForExistence(timeout: 15), "Sheet didn't close")

        // Projects: both devices, then a project's threads, including ones the main list hides.
        scrollToTop(app)
        let projects = app.buttons["Projects"].firstMatch
        XCTAssertTrue(projects.waitForExistence(timeout: 5))
        shot("23-list-actions")
        projects.tap()
        let iosProject = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "iOS app")).firstMatch
        scrollTo(iosProject, in: app)
        shot("24-projects")
        iosProject.tap()
        let macThread = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Fix the iOS build")).firstMatch
        XCTAssertTrue(macThread.waitForExistence(timeout: 10), "No project threads:\n\(app.debugDescription)")
        shot("25-project-threads")
        macThread.tap()
        XCTAssertTrue(app.staticTexts["The iOS build passes now."].waitForExistence(timeout: 10), "Thread on the second device didn't open")
        app.buttons["BackButton"].firstMatch.tap()
        XCTAssertTrue(macThread.waitForExistence(timeout: 5))
        app.buttons["BackButton"].firstMatch.tap()

        // Add a new project on the second device.
        let add = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Add project")).firstMatch
        scrollToAddProject(add, in: app)
        add.tap()
        let mac = app.buttons["Mac Studio"].firstMatch
        XCTAssertTrue(mac.waitForExistence(timeout: 5))
        mac.tap()
        let newProject = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "New project")).firstMatch
        XCTAssertTrue(newProject.waitForExistence(timeout: 5))
        shot("26-add-project-sources")
        newProject.tap()
        XCTAssertTrue(app.staticTexts["Holiday site"].waitForExistence(timeout: 5))
        let create = app.buttons["Create"].firstMatch
        bringOnScreen(create, in: app)
        shot("27-new-project")
        create.tap()
        XCTAssertTrue(app.staticTexts["T3 Code"].waitForExistence(timeout: 15), "Sheet didn't close")

        // Add an existing folder: browse in, then add the one you're inside.
        scrollToTop(app)
        projects.tap()
        scrollToAddProject(add, in: app)
        add.tap()
        XCTAssertTrue(linux.waitForExistence(timeout: 5))
        linux.tap()
        let existing = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Existing folder")).firstMatch
        XCTAssertTrue(existing.waitForExistence(timeout: 5))
        existing.tap()
        let projectsFolder = app.buttons["folder-Projects"].firstMatch
        XCTAssertTrue(projectsFolder.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", ".cache")).firstMatch.exists, "Hidden folders stay hidden")
        projectsFolder.tap()
        XCTAssertTrue(app.staticTexts["/home/demo/Projects"].waitForExistence(timeout: 10))
        shot("28-folder")
        app.buttons["Add this folder"].firstMatch.tap()
        let confirmAdd = app.buttons["Add"].firstMatch
        XCTAssertTrue(confirmAdd.waitForExistence(timeout: 5))
        shot("29-folder-confirm")
        confirmAdd.tap()
        XCTAssertTrue(app.staticTexts["T3 Code"].waitForExistence(timeout: 15), "Sheet didn't close")

        // Clone: look the repository up, then clone the name it found.
        scrollToTop(app)
        projects.tap()
        scrollToAddProject(add, in: app)
        add.tap()
        XCTAssertTrue(mac.waitForExistence(timeout: 5))
        mac.tap()
        let cloneRow = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Clone repository")).firstMatch
        XCTAssertTrue(cloneRow.waitForExistence(timeout: 5))
        cloneRow.tap()
        let find = app.buttons["Find repository"].firstMatch
        XCTAssertTrue(find.waitForExistence(timeout: 5))
        bringOnScreen(find, in: app)
        shot("30-clone")
        find.tap()
        let cloneButton = app.buttons["Clone pingdotgg/t3code"].firstMatch
        XCTAssertTrue(cloneButton.waitForExistence(timeout: 10), "Lookup didn't resolve:\n\(app.debugDescription)")
        bringOnScreen(cloneButton, in: app)
        shot("31-clone-found")
        cloneButton.tap()
        XCTAssertTrue(app.staticTexts["T3 Code"].waitForExistence(timeout: 15), "Sheet didn't close")
    }
}
