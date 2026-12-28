import os
from pathlib import Path
from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parent.parent
ARTIFACTS = ROOT / "artifacts"
ARTIFACTS.mkdir(exist_ok=True)
BASE_URL = os.environ.get("TEST_BASE_URL", "http://localhost:3000")
LOGIN_EMAIL = os.environ.get("TEST_LOGIN_EMAIL")
LOGIN_USERNAME = os.environ.get("TEST_LOGIN_USERNAME")
LOGIN_PASSWORD = os.environ.get("TEST_LOGIN_PASSWORD")

if not LOGIN_EMAIL or not LOGIN_USERNAME or not LOGIN_PASSWORD:
    raise RuntimeError(
        "Set TEST_LOGIN_EMAIL, TEST_LOGIN_USERNAME, and TEST_LOGIN_PASSWORD "
        "to an active database account."
    )


def assert_no_horizontal_overflow(page, name):
    overflow = page.evaluate(
        "document.documentElement.scrollWidth > document.documentElement.clientWidth"
    )
    assert not overflow, f"{name} has horizontal overflow"


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True)
    console_errors = []

    desktop = browser.new_context(viewport={"width": 1440, "height": 1000})
    page = desktop.new_page()
    page.on(
        "console",
        lambda message: console_errors.append(message.text)
        if message.type == "error"
        else None,
    )
    page.on("pageerror", lambda error: console_errors.append(str(error)))
    login_responses = []
    page.on(
        "response",
        lambda response: login_responses.append(
            (response.request.method, response.status)
        )
        if response.url == f"{BASE_URL}/login"
        and response.request.is_navigation_request()
        else None,
    )

    page.goto(f"{BASE_URL}/login")
    page.wait_for_load_state("networkidle")
    assert page.get_by_role("heading", name="Welcome back").is_visible()
    assert_no_horizontal_overflow(page, "desktop login")
    page.screenshot(path=ARTIFACTS / "login-desktop.png", full_page=True)

    page.get_by_label("Username or email").fill(LOGIN_EMAIL)
    page.get_by_label("Password", exact=True).fill("incorrect-password")
    with page.expect_navigation(wait_until="networkidle"):
        page.get_by_role("button", name="Sign in to NetPulse").click()
    assert login_responses[-2:] == [("POST", 303), ("GET", 200)], login_responses
    assert "incorrect" in page.get_by_role("alert").inner_text().lower()

    refresh_response = page.reload(wait_until="networkidle")
    assert refresh_response.request.method == "GET"
    assert page.get_by_role("alert").count() == 0

    page.get_by_label("Username or email").fill(LOGIN_EMAIL)
    page.get_by_label("Password", exact=True).fill(LOGIN_PASSWORD)
    page.get_by_role("button", name="Sign in to NetPulse").click()
    page.wait_for_url("**/dashboard")
    page.wait_for_load_state("networkidle")
    assert page.get_by_role("heading", name="Dashboard", exact=True).is_visible()
    device_map = page.locator("#device-map.leaflet-container")
    device_map.wait_for(state="visible")
    zoom_out = device_map.get_by_role("button", name="Zoom out")
    assert zoom_out.is_disabled()
    device_map.get_by_role("button", name="Zoom in").click()
    assert zoom_out.is_enabled()
    zoom_out.click()
    assert zoom_out.is_disabled()
    bounds = device_map.bounding_box()
    assert 0 <= bounds["y"] and bounds["y"] + bounds["height"] <= page.viewport_size["height"]
    assert page.locator(".user-mini strong").inner_text().strip()
    assert_no_horizontal_overflow(page, "desktop dashboard")
    page.screenshot(path=ARTIFACTS / "dashboard-desktop.png", full_page=True)

    views = page.get_by_role("navigation", name="Dashboard views")
    for label, heading in [("Analytics", "Device health"), ("Network Topology", "Core topology"), ("Operations", "Priority alerts")]:
        tab = views.get_by_role("link", name=label)
        tab.click()
        assert tab.get_attribute("aria-current") == "page"
        assert page.get_by_role("heading", name=heading).is_visible()
        assert page.locator("#device-map").count() == 0
    views.get_by_role("link", name="GIS Map").click()
    device_map.wait_for(state="visible")

    page.get_by_role("link", name="User details").click()
    page.wait_for_url("**/users")
    page.wait_for_load_state("networkidle")
    assert page.get_by_role("heading", name="User details").is_visible()
    assert page.locator(".users-table tbody tr").count() > 0
    assert page.locator(".users-table").get_by_text(LOGIN_EMAIL, exact=True).is_visible()
    assert_no_horizontal_overflow(page, "desktop user details")

    page.get_by_role("link", name="Dashboard", exact=True).click()
    page.wait_for_url("**/dashboard")

    page.get_by_role("button", name="Log out").click()
    page.wait_for_url("**/login")
    assert page.get_by_role("heading", name="Welcome back").is_visible()

    page.get_by_label("Username or email").fill(LOGIN_USERNAME)
    page.get_by_label("Password", exact=True).fill(LOGIN_PASSWORD)
    page.get_by_role("button", name="Sign in to NetPulse").click()
    page.wait_for_url("**/dashboard")
    assert page.locator(".user-mini strong").inner_text().strip() == LOGIN_USERNAME
    page.get_by_role("button", name="Log out").click()
    page.wait_for_url("**/login")

    page.goto(f"{BASE_URL}/dashboard")
    page.wait_for_url("**/login")
    page.goto(f"{BASE_URL}/users")
    page.wait_for_url("**/login")
    desktop.close()

    mobile = browser.new_context(viewport={"width": 390, "height": 844})
    mobile_page = mobile.new_page()
    mobile_page.goto(f"{BASE_URL}/login")
    mobile_page.wait_for_load_state("networkidle")
    assert mobile_page.locator(".mobile-brand").is_visible()
    assert mobile_page.locator(".network-panel").is_hidden()
    assert_no_horizontal_overflow(mobile_page, "mobile login")
    mobile_page.screenshot(path=ARTIFACTS / "login-mobile.png", full_page=True)
    mobile.close()

    browser.close()

    unexpected_errors = [
        error for error in console_errors if "status of 401" not in error
    ]
    assert not unexpected_errors, f"Browser errors: {unexpected_errors}"
    print(
        "E2E_PASS: login, validation, dashboard, user details, logout, "
        "responsive layout"
    )
