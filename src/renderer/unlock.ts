declare const unlockBrowser: (password: string) => Promise<boolean>;
const unlockForm = document.querySelector("form")!;
const passwordInput = document.querySelector("input")!;
const passwordMask = document.querySelector<HTMLElement>(".mask-value")!;
const unlockStatus = document.querySelector<HTMLElement>(".status")!;
let attempts = 0;
passwordInput.addEventListener("input", () => {
  passwordMask.textContent = "*".repeat(Array.from(passwordInput.value).length);
});
unlockForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (passwordInput.disabled || !passwordInput.value) return;
  passwordInput.disabled = true;
  let password = passwordInput.value;
  passwordInput.value = "";
  passwordMask.textContent = "";
  try {
    if (await unlockBrowser(password)) return;
    attempts++;
    unlockStatus.textContent = `Incorrect password. ${Math.max(0, 3 - attempts)} attempts remaining.`;
  } catch { unlockStatus.textContent = "Browser could not unlock."; }
  finally {
    password = "";
    if (attempts < 3) { passwordInput.disabled = false; passwordInput.focus(); }
  }
});
passwordInput.focus();
