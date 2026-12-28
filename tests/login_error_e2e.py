import os

from playwright.sync_api import sync_playwright


BASE_URL = os.environ.get("TEST_BASE_URL", "http://localhost:3000")


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True)
    page = browser.new_page()
    dialogs = []
    login_responses = []
    page.on("dialog", lambda dialog: (dialogs.append(dialog.message), dialog.dismiss()))
    page.on(
        "response",
        lambda response: login_responses.append(
            (response.request.method, response.status)
        )
        if response.url == f"{BASE_URL}/login"
        and response.request.is_navigation_request()
        else None,
    )

    page.goto(f"{BASE_URL}/login", wait_until="networkidle")

    for attempt in range(12):
        page.get_by_label("Username or email").fill(
            f"nonexistent-netpulse-user-{attempt}"
        )
        page.get_by_label("Password", exact=True).fill("incorrect-password")

        with page.expect_navigation(wait_until="networkidle"):
            page.get_by_role("button", name="Sign in to NetPulse").click()

        assert login_responses[-2:] == [("POST", 303), ("GET", 200)], login_responses
        error_message = page.get_by_role("alert").inner_text().lower()
        assert "incorrect" in error_message
        assert "too many login attempts" not in error_message

    refresh_response = page.reload(wait_until="networkidle")
    assert refresh_response.request.method == "GET"
    assert page.get_by_role("alert").count() == 0
    assert not dialogs, f"Unexpected browser dialogs: {dialogs}"

    browser.close()
    print(
        "LOGIN_ERROR_E2E_PASS: repeated failures stay available and refresh is a clean GET"
    )
