import type { BrowserState } from "../../shared/types";
import { el, input, button, select, type Page } from "../dom";
import { invoke, send } from "../bridge";
import { icon } from "../icons";
export function profilesPage(initial: BrowserState): Page {
  const element = el("section", "page profiles-page");
  const current = el(
    "p",
    "hint",
    `CURRENT PROFILE / ${initial.profiles.currentName}`,
  );
  const available = select(
    initial.profiles.available.map((profile) => [
      profile.id,
      profile.username +
        (profile.protected ? " / PASSWORD" : " / EXISTING DATA, NO PASSWORD"),
    ]),
    initial.profiles.currentId,
  );
  available.setAttribute("aria-label", "Choose profile");
  const password = input("Password");
  password.type = "password";
  password.autocomplete = "current-password";
  password.setAttribute("aria-label", "Profile password");
  const loginStatus = el("p", "hint");
  loginStatus.setAttribute("role", "status");
  let busy = false;
  const open = el("button", "primary", "OPEN PROFILE");
  open.type = "submit";
  const login = el(
    "form",
    "profile-form",
    available,
    password,
    open,
    loginStatus,
  );
  const applyPasswordVisibility = () => {
    password.hidden = !initial.profiles.available.find(
      (profile) => profile.id === available.value,
    )?.protected;
    password.required = !password.hidden;
  };
  available.addEventListener("change", applyPasswordVisibility);
  applyPasswordVisibility();
  login.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    loginStatus.textContent = "Opening…";
    try {
      await invoke("profiles:open", {
        id: available.value,
        password: password.value,
      });
      password.value = "";
      loginStatus.textContent = "Profile opened.";
    } catch (error) {
      loginStatus.textContent = String(error);
      password.value = "";
    } finally {
      setBusy(false);
    }
  });
  const remove = button("DELETE PROFILE", async () => {
    if (busy) return;
    if (!password.value) { loginStatus.textContent = "Enter this profile's password to delete it."; password.focus(); return; }
    setBusy(true);
    try {
      await invoke("profiles:delete", { id: available.value, password: password.value });
      password.value = "";
      loginStatus.textContent = "Profile list updated.";
    } catch (error) { loginStatus.textContent = String(error); password.value = ""; }
    finally { setBusy(false); }
  });
  const updateDelete = () => { remove.disabled = busy || available.value === "default" || available.value === initial.profiles.currentId; };
  const setBusy = (value: boolean) => {
    busy = value;
    open.disabled = available.disabled = password.disabled = value;
    updateDelete();
  };
  available.addEventListener("change", updateDelete);
  updateDelete();
  login.append(remove);
  const username = input("Unique username");
  username.autocomplete = "username";
  username.required = true;
  username.minLength = 3;
  username.maxLength = 32;
  username.setAttribute("aria-label", "New profile username");
  const newPassword = input("Password — at least 6 characters");
  newPassword.type = "password";
  newPassword.autocomplete = "new-password";
  newPassword.required = true;
  newPassword.minLength = 6;
  newPassword.maxLength = 256;
  newPassword.setAttribute("aria-label", "New profile password");
  const confirm = input("Repeat password");
  confirm.type = "password";
  confirm.autocomplete = "new-password";
  confirm.required = true;
  confirm.setAttribute("aria-label", "Repeat profile password");
  const createStatus = el("p", "hint");
  createStatus.setAttribute("role", "status");
  const create = el("button", "primary", "CREATE PROFILE");
  create.type = "submit";
  const signup = el(
    "form",
    "profile-form",
    username,
    newPassword,
    confirm,
    create,
    createStatus,
  );
  signup.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (newPassword.value !== confirm.value) {
      createStatus.textContent = "Passwords do not match.";
      return;
    }
    create.disabled = true;
    try {
      await invoke("profiles:create", {
        username: username.value,
        password: newPassword.value,
      });
      newPassword.value = confirm.value = "";
      createStatus.textContent = "Created. Opening the new profile…";
    } catch (error) {
      createStatus.textContent = String(error);
    } finally {
      create.disabled = false;
    }
  });
  element.append(
    el("div", "page-heading", icon("profile"), el("h1", "", "PROFILES")),
    current,
    el("h2", "", "OPEN A PROFILE"),
    login,
    el("h2", "", "CREATE A PROFILE"),
    signup,
    el(
      "p",
      "hint",
      "Profiles keep cookies, history, bookmarks and settings separate. Passwords control access through this browser; profile files are not encrypted. The Default profile contains your existing data and has no password.",
    ),
    button("CLOSE PROFILE / LOG OUT", () => send("profiles:logout")),
  );
  let signature = JSON.stringify(initial.profiles.available);
  const update = (state: BrowserState) => {
    current.textContent = `CURRENT PROFILE / ${state.profiles.currentName}`;
    const key = JSON.stringify(state.profiles.available);
    if (signature === key) return;
    signature = key;
    initial = state;
    const selected = available.value;
    available.replaceChildren(
      ...state.profiles.available.map((profile) => {
        const option = el(
          "option",
          "",
          profile.username +
            (profile.protected
              ? " / PASSWORD"
              : " / EXISTING DATA, NO PASSWORD"),
        );
        option.value = profile.id;
        return option;
      }),
    );
    available.value = selected;
    if (!state.profiles.available.some(profile => profile.id === selected)) available.value = state.profiles.currentId;
    applyPasswordVisibility();
    updateDelete();
  };
  send("profiles:refresh");
  return { element, update };
}
