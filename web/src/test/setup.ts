import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { clearCalendarHandoff } from "../core/chat/calendarPractice";
import { resetStandalonePinned } from "../core/chat/pinnedStandalone";

afterEach(() => {
  resetStandalonePinned();
  clearCalendarHandoff();
});
