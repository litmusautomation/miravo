const USERNAME_SESSION_KEY = "miravo:console-username";

export function readConsoleUsernameHint(): string {
  try {
    const v = sessionStorage.getItem(USERNAME_SESSION_KEY);
    return typeof v === "string" && v.length > 0 ? v : "";
  } catch {
    return "";
  }
}

export function persistConsoleUsernameHint(name: string | null): void {
  try {
    if (name !== null && name.length > 0) {
      sessionStorage.setItem(USERNAME_SESSION_KEY, name);
    } else {
      sessionStorage.removeItem(USERNAME_SESSION_KEY);
    }
  } catch {
    // Storage full or unavailable
  }
}
