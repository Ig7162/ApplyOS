import { startTransition, type ChangeEvent, type FormEvent } from "react";

/**
 * Submit by hand: a form `action` makes React reset the fields afterwards, which would undo a switch that was just
 * turned, or what was typed when the server refuses it.
 */
export const submitKeeping = (action: (data: FormData) => void) => (e: FormEvent<HTMLFormElement>) => {
  e.preventDefault();
  const data = new FormData(e.currentTarget);
  startTransition(() => action(data));
};

/**
 * `onChange` for a switch or select that saves itself by posting its whole form, through the same action and
 * validation as before. `confirmOn` asks before something that lets things go out unread is switched on, `confirmOff`
 * before something that holds them back is switched off.
 */
export const saveOnChange = (confirmOn?: string, confirmOff?: string) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
  const field = e.currentTarget;
  const form = field.form;
  if (!form) return;
  const toggle = field instanceof HTMLInputElement && field.type === "checkbox" ? field : null;
  if (toggle?.checked && confirmOn && !window.confirm(confirmOn)) {
    toggle.checked = false;
    return;
  }
  if (toggle && !toggle.checked && confirmOff && !window.confirm(confirmOff)) {
    toggle.checked = true;
    return;
  }
  // Another field in the form is unusable: show which, and do not leave the switch looking saved.
  if (!form.checkValidity()) {
    if (toggle) toggle.checked = !toggle.checked;
    form.reportValidity();
    return;
  }
  // After React has applied any state this change caused (a second switch becoming disabled).
  setTimeout(() => form.requestSubmit(), 0);
};
