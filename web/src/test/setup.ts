import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { resetStandalonePinned } from "../core/chat/pinnedStandalone";

afterEach(() => resetStandalonePinned());
