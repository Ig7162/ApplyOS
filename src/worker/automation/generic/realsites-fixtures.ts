/**
 * Imitations of markup reported from real runs, for the browser tests. Ids, classes and attributes follow the reports;
 * the pages around them are ours.
 */

export const AVATURE_APPLY = "https://jackhenry.example.test/careers/Register?jobId=123";

const select = (name: string, label: string, options: string[]) =>
  `<div class="field"><label for="${name}">${label}</label><select id="${name}" name="${name.replace(/_\d+$/, "")}"><option value="">--</option>${options.map((o) => `<option>${o}</option>`).join("")}</select></div>`;
const box = (name: string, label: string, more = "") =>
  `<div class="field"><label for="${name}">${label}</label><input id="${name}" name="${name.replace(/_\d+$/, "")}" ${more}></div>`;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const YEARS = Array.from({ length: 30 }, (_, i) => String(2030 - i));

/** The server's page: the same form every time, with new ids, as after a server-side refusal. */
export function avatureForm(serve: number): string {
  const id = (n: string) => `${n}_${serve}`;
  const job = (i: number) => `<h3>Work Experience</h3>
    ${box(id(`company${i}`), "Company Name")}
    ${box(id(`position${i}`), "Position")}
    ${select(id(`current${i}`), "Is current position? ", ["Yes", "No"])}
    <div class="field"><label for="${id(`startm${i}`)}">Start Date</label><select id="${id(`startm${i}`)}" name="startm${i}" aria-label="Start Date"><option value="">Month</option>${MONTHS.map((m) => `<option>${m}</option>`).join("")}</select><select id="${id(`starty${i}`)}" name="starty${i}" aria-label="Start Date"><option value="">Year</option>${YEARS.map((y) => `<option>${y}</option>`).join("")}</select></div>
    <div class="field"><span id="${id(`endl${i}`)}">End Date</span><div role="group" aria-labelledby="${id(`endl${i}`)}"><div role="listbox" tabindex="0" aria-labelledby="${id(`endl${i}`)}">Pick</div></div></div>`;
  return `<!doctype html><title>Register</title><main><form method="post" action="">
    ${box(id("first"), "First name *", "required")}
    ${box(id("home"), "Home Address *", "required")}
    ${job(1)}${job(2)}
    <h3>Languages</h3>
    ${select(id("language"), "Language", ["English", "French", "Spanish"])}
    ${select(id("written"), "Written level", ["Basic", "Fluent", "Native"])}
    ${select(id("spoken"), "Spoken level", ["Basic", "Fluent", "Native"])}
    <button type="submit" formnovalidate>Next</button>
  </form></main>`;
}

export const PAYLOCITY_APPLY = "https://recruiting.paylocity.test/Recruiting/Jobs/Apply/123";

const group = (label: string, body: string, required = true) =>
  `<div class="col-sm-6"><div class="form-group${required ? " form-required" : ""}"><label>${label}${required ? "<span><em>(required)</em></span>" : ""}</label>${body}</div></div>`;
const dropdown = (id: string, label: string, options: string[], required = true) =>
  group(label, `<div><div data-for="${label}" id="${id}" role="combobox" aria-owns="${id}__listbox" aria-expanded="false" aria-haspopup="true" aria-autocomplete="list" tabindex="0" class="rw-dropdownlist rw-widget" data-options="${options.join("|")}"><span tabindex="-1" aria-label="open dropdown" class="rw-dropdownlist-picker rw-select rw-btn">..</span><div class="rw-input">--</div></div></div>`, required);
const input = (id: string, label: string, required = true, more = "") => group(label, `<input data-for="${label}" id="${id}" type="text" ${more}>`, required);
const date = (id: string, label: string) => group(label, `<input id="${id}" placeholder="MM/DD/YYYY" type="text" class="masked"><button type="button" aria-haspopup="dialog" id="${id}-button">cal</button>`, false);
const country = (id: string, label: string) =>
  group(label, `<div class="pcty-input-select-full-container" aria-haspopup="listbox" aria-owns="${id}-list"><input id="${id}" type="text"></div><div id="${id}-list" role="listbox" style="display:none"></div>`);

export const paylocityApply = `<!doctype html><title>Apply</title><main><h1>Job Application</h1><form onsubmit="return false">
<div class="col-xs-12"><div class="section-heading">Personal Information</div>
${input("info.firstName", "First Name")}
${input("info.lastName", "Last Name")}
<div class="col-sm-6"><div class="form-group form-required"><label for="public-site-address-address-1">Address Line 1</label><input id="public-site-address-address-1" role="combobox" aria-autocomplete="list" aria-controls="public-site-address-address-1-autocomplete-list"><div id="public-site-address-address-1-autocomplete-list" role="listbox" style="display:none"></div></div></div>
${input("public-site-address-city", "City")}
${dropdown("info.haveYouWorkedWithUsBefore", "Have you worked with us before?", ["Yes", "No"])}
${dropdown("info.smsOptedIn", "We may use SMS during the hiring process. Do you give us permission to text you?", ["Yes", "No"])}
${dropdown("info.haveYouAppliedWithUsBefore", "Have you applied for a job with us before?", ["Yes", "No"])}
${date("info.dateAvailableToStart", "Available to Start")}
<div class="col-sm-6"><div class="form-group form-required"><label id="hear">How did you hear about us?<span><em>(required)</em></span></label><div role="radiogroup" aria-labelledby="hear">${["Career Fair", "LinkedIn", "Other"].map((o) => `<label style="position:relative;display:block"><div><div><input type="radio" name="hear" aria-labelledby="${o}-for-labelledby" style="opacity:0;position:absolute"></div><span style="position:relative;z-index:2;display:inline-block;width:20px;height:20px;margin-left:-4px"></span><span id="${o}-for-labelledby">${o}</span></div></label>`).join("")}</div></div></div>
<div class="col-sm-6"><div class="form-group"><label>Skills</label><div class="react-tagsinput"><span><span class="react-tagsinput-tag">Matplotlib<a class="react-tagsinput-remove"></a></span><input type="text" class="react-tagsinput-input" placeholder="Type a skill and press enter"></span></div></div></div>
<div class="col-sm-6"><div class="form-group"><label>Resume</label><input type="file" id="btn-resume" name="resume"></div></div>
<input type="file" id="btn-forceResume" style="position:absolute;opacity:0;width:10px;height:10px">
</div>
<div class="col-xs-12 section-wrapper" id="pcty-wr-apply-workhistory"><div><div class="section-heading">Work History</div></div>
<div class="col-xs-12 work-history-group no-horizontal-padding"><div><div class="section-heading">Work History1</div></div>
${input("workHistory.companyName.0", "Company Name", true, 'data-automation-id="workHistoryCompanyName0"')}
${input("workHistory.position.0", "Position")}
${input("workHistory.companyPhone.0", "Company Phone Number", false)}
<div class="col-sm-12"><div class="form-group form-required"><label>Responsibilities<span>(required)</span></label><textarea id="workHistory.responsibilities.0"></textarea></div></div>
${country("public-candidate-work-history-address-0-country", "Country")}
${input("public-candidate-work-history-address-0-city", "City")}
${dropdown("public-candidate-work-history-address-0-state", "State", ["NC", "VA"])}
${input("public-candidate-work-history-address-0-zip", "Zip Code")}
${date("txt-workHistory-startDate-0", "Start Date")}
${input("workHistory.reasonForLeaving.0", "Reason for Leaving")}
<div class="col-sm-6"><label><input type="checkbox" id="workHistory.currentlyWorking.0"> Currently Working Here</label></div>
${dropdown("workHistory.mayWeContactSupervisor.0", "May We Contact for Reference?", ["Yes", "No"], false)}
<button type="button">Delete This Work History</button></div>
<button type="button">Add Work History</button></div>
<div class="col-xs-12 section-wrapper"><div><div class="section-heading">Education History</div></div>
<div class="col-xs-12"><div><div class="section-heading">Education History1</div></div>
${input("educationHistory.name.0", "Name")}
${input("educationHistory.areaOfStudy.0", "Area of Study", false)}
${dropdown("educationHistory.type.0", "Degree Type", ["High School", "College"], false)}
${input("educationHistory.city.0", "City", false)}
${dropdown("educationHistory.state.0", "State", ["NC", "VA"], false)}
<button type="button">Delete This Education History</button></div>
<button type="button">Add Education</button></div>
<button type="submit">Submit Application</button>
</form></main>
<script>
window.sent = { submitted: 0, enters: 0, files: [] };
document.addEventListener('keydown', (e) => { if (e.key === 'Enter') window.sent.enters += 1; });
document.querySelector('form').addEventListener('submit', () => { window.sent.submitted += 1; });
for (const f of document.querySelectorAll('input[type=file]')) f.addEventListener('change', () => window.sent.files.push(f.id));
for (const box of document.querySelectorAll('.rw-dropdownlist')) {
  box.addEventListener('click', (e) => {
    const open = box.querySelector('[role=listbox]');
    const picked = e.target.closest('[role=option]');
    if (picked) box.querySelector('.rw-input').textContent = picked.textContent;
    if (open) { open.remove(); box.setAttribute('aria-expanded', 'false'); return; }
    const list = document.createElement('ul'); list.id = box.id + '__listbox'; list.setAttribute('role', 'listbox');
    for (const o of box.dataset.options.split('|')) { const li = document.createElement('li'); li.className = 'rw-list-option'; li.setAttribute('role', 'option'); li.textContent = o; list.appendChild(li); }
    box.appendChild(list); box.setAttribute('aria-expanded', 'true');
  });
}
for (const i of document.querySelectorAll('.pcty-input-select-full-container input')) {
  const list = document.getElementById(i.id + '-list');
  i.addEventListener('input', () => {
    list.innerHTML = ''; list.style.display = 'block';
    for (const c of ['United States', 'Canada'].filter((x) => x.toLowerCase().includes(i.value.toLowerCase()))) { const o = document.createElement('div'); o.setAttribute('role', 'option'); o.textContent = c; o.onclick = () => { i.value = c; list.style.display = 'none'; }; list.appendChild(o); }
  });
}
// A mask: a whole value set at once is thrown away; typed digits are kept.
for (const i of document.querySelectorAll('input.masked')) {
  i.addEventListener('input', (e) => { if (!e.inputType || e.inputType === 'insertReplacementText' || (e.data || '').length > 1) i.value = ''; });
}
</script>`;
