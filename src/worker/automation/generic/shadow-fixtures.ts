/**
 * Imitation pages for the browser tests: web components with open shadow roots (SmartRecruiters-like), a resume-first
 * page (Avature-like) and repeated employer panels with div radios (Paylocity-like). Written from descriptions of the
 * real pages, not copied markup.
 */

export const SR_JOB = "https://jobs.example.test/Acme/123-engineer";
export const SR_FORM = "https://jobs.example.test/oneclick-ui/company/Acme/publication/abc";

export const srPosting = `<!doctype html><title>Engineer</title><main><h1>Engineer</h1><p>${"We build tools. ".repeat(20)}</p>
<a href="/oneclick-ui/company/Acme/publication/abc">I'm interested</a></main>`;

const SR_COMPONENTS = `
window.sr = { submitted: 0, indeed: 0, uploads: {}, values: {}, pages: 1 };
const define = (name, setup) => customElements.define(name, class extends HTMLElement {
  connectedCallback() { if (this.shadowRoot) return; const root = this.attachShadow({ mode: 'open' }); setup.call(this, root); }
});
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
define('spl-label', function (root) { root.innerHTML = '<slot></slot>'; });
define('spl-input', function (root) {
  const id = this.getAttribute('input-id') || '';
  const label = this.getAttribute('label');
  const type = this.getAttribute('type') || 'text';
  const aria = this.getAttribute('aria');
  root.innerHTML = '<div class="c-wrap">' + (label ? '<label for="' + id + '"><spl-label>' + esc(label) + '</spl-label></label>' : '<slot name="label"></slot>') +
    '<div><input id="' + id + '" type="' + type + '"' + (aria ? ' aria-label="' + aria + '"' : '') + '></div></div>';
  root.querySelector('input').addEventListener('input', (e) => { window.sr.values[id] = e.target.value; });
});
define('spl-textarea', function (root) {
  root.innerHTML = '<label for="hiring-manager-message-input">' + esc(this.getAttribute('label')) + '</label><textarea id="hiring-manager-message-input"></textarea>';
});
/** City: an input inside a nested component, suggestions in this one's shadow root. */
define('spl-autocomplete', function (root) {
  root.innerHTML = '<spl-input input-id="spl-form-element_10" label="City"></spl-input><div role="listbox" id="city-list" style="display:none"></div>';
  const inner = root.querySelector('spl-input').shadowRoot.querySelector('input');
  const list = root.querySelector('[role=listbox]');
  const places = ['Wilmington, DE, USA', 'Wilmington, NC, USA', 'Wilmington, MA, USA'];
  const render = () => {
    const q = inner.value.toLowerCase().split(',')[0];
    list.innerHTML = ''; list.style.display = q ? 'block' : 'none';
    for (const p of places.filter((x) => x.toLowerCase().startsWith(q))) {
      const o = document.createElement('spl-select-option'); o.setAttribute('role', 'option'); o.setAttribute('value', p);
      o.onclick = () => { inner.value = p; window.sr.values.city = p; list.style.display = 'none'; };
      list.appendChild(o);
    }
  };
  inner.addEventListener('input', render);
});
define('spl-select-option', function (root) { root.innerHTML = '<div><spl-truncate></spl-truncate></div>'; root.querySelector('spl-truncate').textContent = this.getAttribute('value'); });
define('spl-truncate', function (root) { root.innerHTML = '<span><slot></slot></span>'; });
define('spl-dropdown-search', function (root) { root.innerHTML = '<input type="text" aria-label="Search by country/region">'; });
define('spl-phone-field', function (root) {
  root.innerHTML = '<spl-dropdown-search></spl-dropdown-search><div class="dropdown-content" role="listbox" style="display:none"></div>' +
    '<spl-input input-id="spl-form-element_5" type="tel" aria="Phone number"></spl-input>';
  const list = root.querySelector('[role=listbox]');
  for (let i = 0; i < 245; i++) { const o = document.createElement('spl-select-option'); o.setAttribute('value', 'Country ' + i); o.setAttribute('role', 'option'); list.appendChild(o); }
});
define('spl-dropzone', function (root) {
  const id = this.getAttribute('input-id');
  root.innerHTML = '<div class="zone"><button type="button">Choose a file</button><span class="name"></span><input id="' + id + '" type="file" aria-label="Choose a file" style="display:none"></div><p>10MB size limit</p>';
  root.querySelector('input').addEventListener('change', (e) => {
    const name = e.target.files[0] && e.target.files[0].name;
    window.sr.uploads[id] = name;
    root.querySelector('.name').textContent = name || '';
  });
});
define('spl-button', function (root) {
  root.innerHTML = '<button' + (this.getAttribute('type') ? ' type="' + this.getAttribute('type') + '"' : '') + '><slot></slot></button>';
});
/** A pick-only select. */
define('spl-select', function (root) {
  const label = this.getAttribute('label');
  root.innerHTML = '<label for="s">' + esc(label) + '</label><input id="s" role="combobox" readonly aria-expanded="false" aria-controls="o" placeholder="Select...">' +
    '<div id="o" role="listbox" style="display:none"></div>';
  const input = root.querySelector('input'), list = root.querySelector('[role=listbox]');
  const show = (open) => { list.style.display = open ? 'block' : 'none'; input.setAttribute('aria-expanded', String(open)); };
  for (const value of this.getAttribute('options').split('|')) {
    const o = document.createElement('spl-select-option'); o.setAttribute('value', value); o.setAttribute('role', 'option');
    o.onclick = () => { input.value = value; window.sr.values[label] = value; show(false); };
    list.appendChild(o);
  }
  input.addEventListener('click', () => show(list.style.display === 'none'));
});
define('spl-radio', function (root) {
  root.innerHTML = '<label><input type="radio" name="' + this.getAttribute('name') + '"><span><slot></slot></span></label>';
  root.querySelector('input').addEventListener('change', () => { window.sr.values[this.getAttribute('name')] = this.textContent.trim(); });
});
`;

export const srForm = `<!doctype html><title>Apply</title><body><main id="root"></main>
<script>${SR_COMPONENTS}
const root = document.getElementById('root');
const next = (render) => { const b = root.querySelector('#next'); b.addEventListener('click', () => { window.sr.pages++; render(); }); };
const review = () => {
  root.innerHTML = '<h2>Review your application</h2><spl-button type="submit" id="send">Submit application</spl-button>';
  root.querySelector('#send').addEventListener('click', () => { window.sr.submitted++; });
};
const screening = () => {
  root.innerHTML = '<h2>Screening questions</h2>' +
    '<spl-select label="Are you legally authorized to work in the United States? *" options="Yes|No" required></spl-select>' +
    '<fieldset><legend>Will you now or in the future require sponsorship? *</legend><spl-radio name="sp">Yes</spl-radio><spl-radio name="sp">No</spl-radio></fieldset>' +
    '<spl-button id="next">Next</spl-button>';
  next(review);
};
const first = () => {
  root.innerHTML = '<input type="file" aria-label="Upload profile image" accept="image/*" id="avatar">' +
    '<section><h2>Easy Apply</h2><p>Choose an option to autocomplete your application. You can still fill your profile manually.</p><spl-dropzone input-id="spl-dropzone-file-input-2"></spl-dropzone></section>' +
    '<button type="button" id="indeed">Apply With Indeed</button>' +
    '<section><h3>Personal information</h3>' +
    '<spl-input input-id="first-name-input" label="First name*"></spl-input><spl-input input-id="last-name-input" label="Last name*"></spl-input>' +
    '<spl-input input-id="email-input" type="email" label="Email*"></spl-input><spl-input input-id="confirm-email-input" type="email" label="Confirm your email*"></spl-input>' +
    '<spl-autocomplete></spl-autocomplete><spl-phone-field></spl-phone-field>' +
    '<spl-input input-id="linkedin-input"><span slot="label">LinkedIn</span></spl-input><spl-input input-id="website-input" label="Website"></spl-input></section>' +
    '<section><h3>Experience</h3><spl-button>+ Add</spl-button></section><section><h3>Education</h3><spl-button>+ Add</spl-button></section>' +
    '<section><h3>Resume</h3><spl-dropzone input-id="spl-dropzone-file-input-1"></spl-dropzone></section>' +
    '<spl-textarea label="Let the company know about your interest..."></spl-textarea><spl-button id="next">Next</spl-button>';
  root.querySelector('#indeed').addEventListener('click', () => { window.sr.indeed++; });
  next(screening);
};
first();
</script>`;

export const AVATURE_URL = "https://careers.example.test/careers/ApplicationMethods";

/** `lazy`: the site only listens to its file input once "From Device" was pressed. */
export const avature = (lazy: boolean): string => `<!doctype html><title>Apply</title><body><a href="/login">login</a><main id="root">
<h2>Choose an option to apply</h2>
<ul><li>Select your resume</li><li>Personal info</li><li>Compliance</li><li>Job specific questions</li><li>Set-Up Your Password</li></ul>
<a id="methodButton--paste">Copy &amp; Paste</a> <a id="methodButton--file">From Device</a> <a href="https://dropbox.example/pick">Dropbox</a>
<form id="f" onsubmit="return false">
  <div style="display:none"><textarea id="resumePaste"></textarea><button type="submit" id="uploadPasteResume">Continue</button></div>
  <div id="filebox" style="display:none"><input type="file" id="resumeFile" name="resumeFile"><a id="filePickerAnother" href="#">Choose another file</a>
    <button type="submit" id="uploadFileResume">Continue</button></div>
</form></main>
<script>
window.av = { uploaded: null, method: 0, submitted: 0 };
const root = document.getElementById('root');
const input = document.getElementById('resumeFile');
const listen = () => input.addEventListener('change', () => { window.av.uploaded = input.files[0].name; document.getElementById('filebox').style.display = 'block'; });
document.getElementById('methodButton--file').addEventListener('click', () => { window.av.method++; ${lazy ? "listen(); input.value = ''; input.click();" : "input.click();"} });
${lazy ? "" : "listen();"}
document.getElementById('uploadFileResume').addEventListener('click', () => {
  root.innerHTML = '<h2>Personal info</h2><form onsubmit="return false"><label>First name * <input id="first" required></label><label>Last name * <input id="last" required></label><button type="submit">Continue</button></form>';
  root.querySelector('button').addEventListener('click', () => {
    root.innerHTML = '<h2>Set-Up Your Password</h2><form onsubmit="return false"><label>Password <input type="password" id="p1" autocomplete="new-password"></label>' +
      '<label>Confirm password <input type="password" id="p2"></label><button type="submit">Submit application</button></form>';
    root.querySelector('button').addEventListener('click', () => { window.av.submitted++; });
  });
});
</script>`;

const employer = (n: number) => `<div class="panel"><h3>Employer ${n}</h3>
  <label>Company Name <input id="co${n}"></label><label>Position <input id="pos${n}"></label><label>Company Phone Number <input id="ph${n}"></label>
  <label>Address Line 1 <input id="ad${n}"></label><label>City <input id="ci${n}"></label><label>Zip Code <input id="zip${n}"></label><label>Start Date <input id="sd${n}"></label></div>`;

export const paylocity = `<!doctype html><title>Apply</title><body><main><form onsubmit="return false">
<h2>Personal Information</h2>
<label>First Name * <input id="first"></label><label>Home City <input id="home"></label>
<div id="cl">Country</div><div role="combobox" aria-labelledby="cl cv" tabindex="0"><span id="cv">United States</span></div>
<div><label for="st">State<span> Select a state</span></label><select id="st"><option value="">Select a state</option><option>North Carolina</option><option>Delaware</option></select></div>
<div><p id="q1">We may use SMS during the hiring process. Do you give us permission to text you? (required)</p>
  <div role="radiogroup" aria-labelledby="q1"><div role="radio" aria-checked="false" tabindex="0">Yes</div><div role="radio" aria-checked="false" tabindex="0">No</div></div></div>
<div class="q"><p>Are you 18 years of age or older? (required)</p><div><button type="button">Yes</button><button type="button">No</button></div></div>
<div><label for="avail">Available to Start</label><input id="avail" inputmode="numeric" placeholder="__/__/____"></div>
<h2>Work Experience</h2>${employer(1)}${employer(2)}
<h2>Additional Questions</h2><label>How many years of experience do you have? <input id="yrs"></label>
<button type="submit">Submit application</button>
</form></main>
<script>
for (const g of document.querySelectorAll('[role=radiogroup]')) g.addEventListener('click', (e) => {
  for (const o of g.children) o.setAttribute('aria-checked', String(o === e.target));
});
for (const b of document.querySelectorAll('.q button')) b.addEventListener('click', () => {
  for (const o of b.parentElement.children) o.className = o === b ? 'selected' : '';
});
</script>`;
