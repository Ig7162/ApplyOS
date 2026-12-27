/** Second round of markup reported from real runs. Ids, classes and attributes follow the reports; the pages around them are ours. */

const rs = (n: number, id: string, label: string, options: string[], value = "") => `
<div class="external-form__field"><div><label class="external-form__label"><span class="external-form__label--title">${label}</span></label></div>
<div class="react-select css-b62m3t-container hide-sm-block" data-n="${n}" data-options="${options.join("|")}">
<span id="react-select-${n}-live-region" class="css-7pg0cj-a11yText"></span>
<div class="react-select__control"><div class="react-select__value-container">
${value ? `<div class="react-select__single-value">${value}</div>` : `<div class="react-select__placeholder">Select...</div>`}
<div class="react-select__input-container"><input class="react-select__input" id="${id}" tabindex="0" type="text" aria-autocomplete="list" aria-expanded="false" aria-haspopup="true" role="combobox" autocomplete="off" value=""></div>
</div><div class="react-select__indicators">v</div></div></div>
<select class="show-sm-block" name="${id}_native" style="display:none"><option></option>${options.map((o) => `<option>${o}</option>`).join("")}</select></div>`;

/** Behaves as react-select v5 does: opens on mousedown, lists under the input's ids, filters by substring, closes on blur. */
const REACT_SELECT = `
for (const root of document.querySelectorAll('.react-select')) {
  const n = root.dataset.n, input = root.querySelector('input'), control = root.querySelector('.react-select__control');
  const values = root.querySelector('.react-select__value-container');
  const close = () => { root.querySelector('.react-select__menu')?.remove(); input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-controls'); input.value = ''; };
  const open = () => {
    root.querySelector('.react-select__menu')?.remove();
    const menu = document.createElement('div'); menu.className = 'react-select__menu';
    const list = document.createElement('div'); list.className = 'react-select__menu-list'; list.id = 'react-select-' + n + '-listbox'; list.setAttribute('role', 'listbox');
    root.dataset.options.split('|').filter((o) => o.toLowerCase().includes(input.value.toLowerCase())).forEach((o, i) => {
      const el = document.createElement('div'); el.className = 'react-select__option'; el.id = 'react-select-' + n + '-option-' + i; el.setAttribute('role', 'option'); el.textContent = o;
      el.addEventListener('mousedown', (e) => e.preventDefault());
      el.addEventListener('click', () => {
        values.querySelector('.react-select__single-value, .react-select__placeholder')?.remove();
        const v = document.createElement('div'); v.className = 'react-select__single-value'; v.textContent = o; values.prepend(v); close();
      });
      list.appendChild(el);
    });
    menu.appendChild(list); root.appendChild(menu);
    input.setAttribute('aria-expanded', 'true'); input.setAttribute('aria-controls', list.id);
  };
  control.addEventListener('mousedown', (e) => { e.preventDefault(); input.focus(); if (input.getAttribute('aria-expanded') === 'true') close(); else open(); });
  input.addEventListener('input', open);
  input.addEventListener('blur', close);
}`;

export const PINPOINT_APPLY = "https://careers.wolve.example.test/en/postings/0f8c2a11-1111-2222-3333-444455556666/applications/new";
const style = `<style>.react-select__value-container{display:grid;position:relative}.react-select__value-container>*{grid-area:1/1/2/3}
.react-select__input-container input{border:0;width:2px;min-width:2px;outline:0;background:transparent}
.react-select__single-value,.react-select__placeholder{position:relative;z-index:1}</style>`;
const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const part = (cls: string, q: string, options: string[]) =>
  `<select class="date-select__field ${cls}" aria-label="${q}"><option value="">-</option>${options.map((o) => `<option value="${o}">${o}</option>`).join("")}</select>`;
export const GRADUATION = "Please indicate your most recent or expected graduation year/date";

export const pinpoint = `<!doctype html><title>Apply</title>${style}<main><h1>Apply</h1>
<aside class="job-alerts"><form role="search"><label>Locations <input type="text" name="loc"></label><label>Job Title <input type="text" name="title"></label><button type="submit">Search jobs</button></form></aside>
<div class="job-alert-widget"><label>Locations <input type="text" name="alert_loc"></label></div>
<form id="application" onsubmit="return false">
<label>First name * <input name="first" required></label>
<label>Last name * <input name="last" required></label>
<label>Email * <input type="email" name="email" required></label>
${rs(2, "application_form[application][country]", "Country", ["Canada", "United Kingdom", "United States"], "United States")}
${rs(3, "application_form[application][source]", "How did you hear about this job?", ["Job board", "LinkedIn", "Other"])}
<div class="external-form__field"><div class="external-form__label" id="grad-label"><span class="external-form__label--title">${GRADUATION}</span><span>If you do not know the exact graduation date, please give your best estimate.</span></div>
<div class="date-select" role="group" aria-labelledby="grad-label">${part("day", GRADUATION, Array.from({ length: 31 }, (_, i) => String(i + 1)))}${part("month", GRADUATION, months)}${part("year", GRADUATION, ["2030", "2029", "2028", "2027", "2026", "2025"])}</div></div>
<button type="submit">Submit application</button></form></main>
<script>${REACT_SELECT}</script>`;

export const UKG = "https://secure7.saashr.example.test/ta/6001.careers?ShowJob=1";
const ukgForm = `<form onsubmit="return false"><label>First name * <input name="first" required></label><label>Last name * <input name="last" required></label>
<label>Email * <input type="email" name="email" required></label><button type="submit">Submit application</button></form>`;
/** Apply opens the choice at the same address; `onFile` is what the site does with a resume. */
export const ukg = (onFile: "nothing" | "form") => `<!doctype html><title>Careers</title><main id="m"><h1>Engineer</h1><button type="button" id="apply">Apply</button></main>
<template id="choice"><h2>Hello, let's start your application</h2><h3>What's the best way to get your info?</h3>
<div class="c-direct-file-upload"><input class="c-direct-file-upload__input-file" type="file" style="display:none"></div>
<button type="button">Use my resume</button><button type="button" aria-label="Type it in myself">Type it in myself</button>
<p>Applied here before? <a href="#">Log in</a></p></template>
<template id="form">${ukgForm}</template>
<script>
const m = document.querySelector('#m');
const show = (id) => m.replaceChildren(document.querySelector(id).content.cloneNode(true));
document.addEventListener('click', (e) => {
  if (e.target.id === 'apply') show('#choice');
  if (e.target.textContent === 'Type it in myself') show('#form');
});
document.addEventListener('change', (e) => { if (e.target.type === 'file' && '${onFile}' === 'form') show('#form'); });
</script>`;

export const ORACLE = "https://icfcjb.fa.ocs.oraclecloud.example.test/hcmUI/CandidateExperience/en/sites/CX/job/1/apply/email";
/** The first page is an email and a privacy box; the action bar is a footer inside the content. Then a code. */
export const oracle = `<!doctype html><title>Apply</title><main id="m"><h1>Apply</h1><form onsubmit="return false">
<label>Email Address * <input type="email" name="primary-email" required></label>
<label><input type="checkbox" required> I have read the Important Privacy Information</label></form>
<footer class="apply-flow-footer"><button type="button">CANCEL</button><button type="button" id="next">NEXT</button></footer></main>
<script>document.querySelector('#next').addEventListener('click', () => {
  document.querySelector('#m').innerHTML = '<h1>Confirm your identity</h1><p>We sent a code to your email.</p><form onsubmit="return false"><label>Verification code <input name="code" required></label></form><footer><button type="button" id="verify">VERIFY</button></footer>';
  document.querySelector('#verify').addEventListener('click', () => {
    if (document.querySelector('input[name="code"]').value === '482913') document.querySelector('#m').innerHTML = '<h1>Verified</h1><form><label>Favourite colour <input name="colour" required></label></form>';
  });
});</script>`;

/** Six one-character boxes; the right code shows the next step, a Submit button is never needed. */
export const BOXES = "https://icfcjb.fa.ocs.oraclecloud.example.test/hcmUI/CandidateExperience/en/sites/CX/job/2/apply/email";
export const boxes = `<!doctype html><title>Apply</title><main id="m"><h1>Confirm your identity</h1><p>We sent a code to your email.</p>
<form onsubmit="return false">${[1, 2, 3, 4, 5, 6].map((n) => `<input aria-label="Digit ${n}" name="d${n}" maxlength="1" inputmode="numeric">`).join("")}
<button type="button" id="verify">Verify</button></form></main>
<script>document.querySelector('#verify').addEventListener('click', () => {
  const code = [...document.querySelectorAll('input')].map((i) => i.value).join('');
  document.querySelector('#m').innerHTML = code === '482913' ? '<h1>Thanks</h1><form><label>Favourite colour <input name="colour" required></label></form>' : '<p role="alert">Wrong code</p>' + document.querySelector('#m').innerHTML;
});</script>`;

/** The candidate page after the email: a modal, six boxes, and only an address to say the code was emailed. */
export const PIN_URL = "https://icfcjb.fa.ocs.oraclecloud.example.test/hcmUI/CandidateExperience/en/sites/CX/job/3/apply/email";
export const pinModal = `<!doctype html><title>Apply</title><style>.veil{position:fixed;inset:0;background:#0008}.modal{margin:40px auto;width:420px;background:#fff;padding:16px}</style>
<main><h1>Apply</h1><form><label>Email Address <input type="email" value="zelda@example.test"></label></form></main>
<div class="veil"><div class="modal" role="dialog" aria-modal="true"><h2>Confirm Your Identity</h2><p>Enter the 6-digit code sent to z***@example.test</p>
${[1, 2, 3, 4, 5, 6].map((n) => `<input aria-label="Pin code digit ${n}" id="pin-code-${n}" maxlength="1" size="2">`).join("")}
<button type="button">Verify</button><button type="button">Send New Code</button></div></div>
<script>document.querySelector('.modal button').addEventListener('click', () => {
  const code = [...document.querySelectorAll('.modal input')].map((i) => i.value).join('');
  if (code === '482913') document.body.innerHTML = '<main><h1>Thanks</h1><form><label>Favourite colour <input name="colour" required></label></form></main>';
});</script>`;

/** One page, nothing the code can fill, nothing to send with. */
export const DEAD_END = "https://jobs.example.test/apply/1";
export const deadEnd = `<!doctype html><title>Apply</title><main><h1>Apply</h1><form><label>Favourite colour <input name="colour"></label>
<label>Lucky number <input name="lucky"></label></form></main>`;

export const WIDGETS_URL = "https://recruiting.paylocity.example.test/Recruiting/Jobs/Apply/9";
const rw = (id: string, options: string[]) =>
  `<div id="${id}" role="combobox" tabindex="0" aria-owns="${id}__listbox" aria-expanded="false" aria-haspopup="true" class="rw-dropdownlist" data-options="${options.join("|")}" style="position:relative;height:30px;border:1px solid"><div class="rw-input">--</div></div>`;
/** A list that only closes on blur and lies over the next field; a radio whose state is drawn a moment late. */
export const widgets = `<!doctype html><title>Apply</title><main><form onsubmit="return false">
${rw("first", ["High School", "College"])}${rw("second", ["Associate's Degree", "Bachelor's Degree"])}
<div style="height:200px"></div>
<label style="position:relative;display:block"><input type="radio" name="hear" id="radio" style="opacity:0;position:absolute"><span style="position:relative;z-index:2;display:inline-block;width:20px;height:20px;margin-left:-4px"></span>LinkedIn</label>
</form></main>
<script>
for (const box of document.querySelectorAll('.rw-dropdownlist')) {
  const close = () => { box.querySelector('[role=listbox]')?.remove(); box.setAttribute('aria-expanded', 'false'); };
  box.addEventListener('blur', close);
  box.addEventListener('mousedown', (e) => e.preventDefault());
  box.addEventListener('click', (e) => {
    box.focus();
    const picked = e.target.closest('[role=option]');
    if (picked) { box.querySelector('.rw-input').textContent = picked.textContent; return close(); }
    if (box.querySelector('[role=listbox]')) return;
    const list = document.createElement('ul'); list.id = box.id + '__listbox'; list.setAttribute('role', 'listbox');
    list.style.cssText = 'position:absolute;top:30px;left:0;right:0;height:120px;margin:0;background:#fff;z-index:9';
    for (const o of box.dataset.options.split('|')) { const li = document.createElement('li'); li.setAttribute('role', 'option'); li.textContent = o; list.appendChild(li); }
    box.appendChild(list); box.setAttribute('aria-expanded', 'true');
  });
}
const radio = document.querySelector('#radio');
document.querySelector('label').addEventListener('click', (e) => { e.preventDefault(); setTimeout(() => { radio.checked = true; }, 300); });
</script>`;

export const AUTOFILL_URL = "https://recruiting.paylocity.example.test/Recruiting/Jobs/Apply/11";
const panel = (kind: string, title: string, fields: string[]) => `<div class="entry"><h3>${title} \${n}</h3>${fields.map((f) => `<label>${f} <input name="${kind}.x.\${n}.${f.toLowerCase().replace(/ /g, "")}"></label>`).join("")}<button type="button">Remove this ${title.toLowerCase()}</button></div>`;
/** A ticked "Fill out application with my resume" makes the site's parser add three jobs on upload. */
export const autofill = `<!doctype html><title>Apply</title><main><h1>Job Application</h1><form onsubmit="return false">
<label>First name * <input name="first" required></label><label>Email * <input type="email" name="email" required></label>
<label>Select Resume to Upload <input type="file" name="resume" id="resume"></label>
<label><input type="checkbox" name="useAttachedResumeToFillOutApplication" checked> Fill out application with my resume</label>
<h2>Work History</h2><div id="work"></div><button type="button" id="addWork">Add Work History</button>
<h2>Education</h2><div id="edu"></div><button type="button" id="addEdu">Add Education</button>
<button type="submit">Submit application</button></form></main>
<script>
window.parsed = 0;
const work = (n) => document.querySelector('#work').insertAdjacentHTML('beforeend', \`${panel("workHistory", "Work History", ["Company", "Job Title"])}\`);
const edu = (n) => document.querySelector('#edu').insertAdjacentHTML('beforeend', \`${panel("educationHistory", "Education", ["School", "Degree"])}\`);
document.querySelector('#addWork').addEventListener('click', () => work(document.querySelectorAll('#work .entry').length + 1));
document.querySelector('#addEdu').addEventListener('click', () => edu(document.querySelectorAll('#edu .entry').length + 1));
document.querySelector('#resume').addEventListener('change', () => { if (document.querySelector('[type=checkbox]').checked) for (let i = 0; i < 3; i++) { window.parsed++; work(i + 1); } });
</script>`;

export const DATE_URL = "https://recruiting.paylocity.example.test/Recruiting/Jobs/Apply/12";
/** A box that drops anything typed: only its calendar button sets it. */
export const calendarOnly = `<!doctype html><title>Apply</title><main><form onsubmit="return false"><label for="info.dateAvailableToStart">Available to Start</label>
<div><input id="info.dateAvailableToStart" placeholder="MM/DD/YYYY"><button type="button" aria-haspopup="dialog" id="open">cal</button></div></form></main>
<script>
const input = document.getElementById('info.dateAvailableToStart');
input.addEventListener('blur', () => { if (!input.dataset.picked) input.value = ''; });
document.querySelector('#open').addEventListener('click', () => {
  const box = document.createElement('div'); box.setAttribute('role', 'dialog');
  box.innerHTML = '<div>January 2027</div>';
  for (let d = 1; d <= 31; d++) { const b = document.createElement('button'); b.type = 'button'; b.textContent = d; b.onclick = () => { input.dataset.picked = 1; input.value = '01/' + String(d).padStart(2, '0') + '/2027'; box.remove(); }; box.appendChild(b); }
  document.querySelector('main').appendChild(box);
});
</script>`;

export const EMPLOYER_URL = "https://recruiting.paylocity.example.test/Recruiting/Jobs/Apply/13";
const box = (id: string, label: string) => `<div class="form-group form-required"><label>${label}<span><em>(required)</em></span></label><input data-for="${label}" id="${id}" type="text" required></div>`;
export const employerEntry = `<!doctype html><title>Apply</title><main><h1>Job Application</h1><form onsubmit="return false">
<label>First Name <input name="first" required></label><label>Email <input type="email" name="email" required></label>
<div class="section-wrapper"><div class="section-heading">Work History</div><div class="work-history-group"><div class="section-heading">Work History1</div>
${box("workHistory.companyName.0", "Company Name")}${box("workHistory.position.0", "Position")}${box("workHistory.address.0", "Address")}${box("workHistory.city.0", "City")}
${box("workHistory.state.0", "State")}${box("workHistory.zip.0", "Zip Code")}${box("workHistory.reasonForLeaving.0", "Reason for Leaving")}
<button type="button">Delete This Work History</button></div></div>
<button type="submit">Submit Application</button></form></main>`;
