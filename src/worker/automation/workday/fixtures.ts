/**
 * A Workday tenant in one page, modelled on the public apply flow and its data-automation-id names: posting -> Apply ->
 * Apply Manually -> Sign In -> My Information -> My Experience -> Application Questions -> Voluntary Disclosures ->
 * Self Identify -> Review. Imitation markup, not copied from a real tenant. `window.wd` records what happened.
 */

export const TENANT = "acme.wd5.myworkdayjobs.com";
export const JOB_URL = `https://${TENANT}/en-US/External/job/Remote/Software-Engineer_R1`;

export interface FixtureOptions {
  /** Where the flow starts (default: the job posting). */
  start?: "posting" | "info" | "experience" | "questions" | "disclosures" | "selfid" | "review";
  /** Application Questions has one more box, optional in its markup, that the server refuses to take empty. */
  serverRequiresNote?: boolean;
  /** How many jobs the resume parser "reads" from an upload (default 1). */
  parsedJobs?: number;
  /** The sign-in step shows social buttons and "Sign in with email" before the form. */
  socialFirst?: boolean;
  /** My Information and Self Identify let an empty required box through (a tenant that only checks at Submit). */
  lenient?: boolean;
  /**
   * The date boxes as real Workday draws them: the shown "MM" / "YYYY" is a display div over the input ("covered"), or
   * the input is 1px and see-through and keeps nothing itself, only the display does ("tiny").
   */
  dates?: "covered" | "tiny";
  /**
   * The search lists of a busy tenant: the list from before the search stays up until the server answers, and an open
   * list lies over the fields below until Escape or a pick closes it.
   */
  slowLists?: boolean;
  /**
   * The school list does not hold the user's school, only one of the same town and "Other"; and an open list stays over
   * the fields below through a blur and Escape, until something beside it is clicked.
   */
  unlistedSchool?: boolean;
}

const script = `
const wd = window.wd = { step: '', submitted: 0, saved: {}, enters: 0, removed: 0, clicks: [] };
const root = document.getElementById('root');
const el = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstChild; };
let ids = 0;
const req = '<abbr title="required">*</abbr>';
const field = (id, label, required, inner, group) => group
  ? '<div data-automation-id="formField-' + id + '"><fieldset><legend>' + label + (required ? req : '') + '</legend>' + inner + '</fieldset></div>'
  : '<div data-automation-id="formField-' + id + '"><label for="' + id + '">' + label + (required ? req : '') + '</label>' + inner + '</div>';
const text = (id, label, required, value) => field(id, label, required, '<input type="text" id="' + id + '" data-automation-id="' + id + '" value="' + (value || '') + '"' + (required ? ' aria-required="true"' : '') + '>');
const dropdown = (id, label, required, options, value) => field(id, label, required,
  '<button type="button" id="' + id + '" aria-haspopup="listbox" data-options="' + options.join('|') + '" aria-label="' + label + ' ' + (value || 'Select One') + (required ? ' Required' : '') + '">' + (value || 'Select One') + '</button>');
const prompt = (id, label, required, options, pill, multi) => field(id, label, required,
  '<div data-automation-id="multiSelectContainer" data-options="' + options.join('|') + '"' + (multi ? ' data-multi="1"' : '') + '>' +
  '<ul data-automation-id="selectedItemList" role="listbox">' + (pill ? pillHtml(pill) : '') + '</ul>' +
  '<div data-automation-id="multiselectInputContainer"><input id="' + id + '" data-automation-id="searchBox" placeholder="Search" autocomplete="off"></div></div>');
function pillHtml(t) { return '<li role="option" data-automation-id="selectedItem"><div data-automation-id="DELETE_charm" role="button">x</div><p data-automation-id="promptOption">' + t + '</p></li>'; }
const date = (id, label, required, parts, values) => field(id, label, required,
  '<div data-automation-id="dateInputWrapper">' + parts.map((p) => '<input type="text" role="spinbutton" inputmode="numeric" aria-label="' + p + '" data-automation-id="dateSection' + p + '-input" size="' + (p === 'Year' ? 4 : 2) + '" value="' + ((values || {})[p] || '') + '" placeholder="' + p + '">').join('/') + '</div>', true);
if (OPTIONS.dates) {
  const style = document.createElement('style');
  style.textContent = '.date-section{position:relative;display:inline-block;width:60px;height:24px}.date-section input{position:absolute;left:0;top:0;width:60px;height:24px;border:0;padding:0}' +
    '.date-display{position:absolute;left:0;top:0;width:60px;height:24px;background:#fff;z-index:2}' + (OPTIONS.dates === 'tiny' ? '.date-section input{width:1px;height:1px;opacity:0;left:30px;top:12px}' : '');
  document.head.appendChild(style);
  new MutationObserver(() => {
    for (const input of root.querySelectorAll('input[role="spinbutton"]:not([data-drawn])')) {
      input.dataset.drawn = '1';
      const part = input.getAttribute('aria-label');
      const section = el('<div class="date-section" data-automation-id="dateSection' + part + '"></div>');
      input.replaceWith(section);
      const shown = el('<div class="date-display" data-automation-id="dateSection' + part + '-display">' + (input.value || (part === 'Year' ? 'YYYY' : part === 'Day' ? 'DD' : 'MM')) + '</div>');
      section.append(input, shown);
      let typed = '';
      input.addEventListener('input', () => {
        if (OPTIONS.dates === 'covered') { shown.textContent = input.value; return; }
        typed = input.value === '' ? '' : (typed + input.value).slice(part === 'Year' ? -4 : -2);
        input.value = '';
        shown.textContent = typed;
        if (typed) input.setAttribute('aria-valuenow', String(Number(typed))); else input.removeAttribute('aria-valuenow');
      });
    }
  }).observe(root, { childList: true, subtree: true });
}
const check = (id, label, required, checked) => field(id, label, required, '<input type="checkbox" id="' + id + '"' + (checked ? ' checked' : '') + (required ? ' aria-required="true"' : '') + '>');

const closeLists = () => document.querySelectorAll('[data-popup]').forEach((n) => n.remove());
document.addEventListener('click', (e) => {
  const t = e.target;
  wd.clicks.push((t.textContent || '').trim().slice(0, 40));
  if (t.closest('[data-automation-id="DELETE_charm"], [data-automation-id="panel-set-delete-button"]')) wd.removed++;
  if (OPTIONS.unlistedSchool && !t.closest('[data-popup]') && !t.matches('input[data-automation-id="searchBox"]') && !t.closest('button[aria-haspopup="listbox"]')) closeLists();
  const button = t.closest('button[aria-haspopup="listbox"]');
  if (button) {
    const open = document.querySelector('[data-popup="' + button.id + '"]');
    closeLists();
    if (open) return;
    const list = el('<ul role="listbox" data-popup="' + button.id + '" id="list-' + button.id + '"><li role="option">Select One</li></ul>');
    button.setAttribute('aria-controls', list.id);
    setTimeout(() => {
      for (const o of button.dataset.options.split('|')) {
        const li = el('<li role="option">' + o + '</li>');
        li.onclick = () => { button.textContent = o; closeLists(); };
        list.appendChild(li);
      }
    }, 30);
    document.body.appendChild(list);
    return;
  }
  const box = t.matches('input[data-automation-id="searchBox"]') ? t : null;
  if (box && !document.querySelector('[data-popup="' + box.id + '"]')) search(box, '');
});
function search(box, query) {
  closeLists();
  const container = box.closest('[data-automation-id="multiSelectContainer"]');
  const pop = el('<div data-automation-id="activeListContainer" data-popup="' + box.id + '" role="listbox"></div>');
  const all = container.dataset.options.split('|');
  // Unsearched, Workday shows only the first few.
  const hits = query ? all.filter((o) => o.toLowerCase().includes(query.toLowerCase())) : all.slice(0, 2);
  if (hits.length === 0 && OPTIONS.unlistedSchool) pop.appendChild(el('<div role="option" data-automation-id="menuItem" aria-label="No Items.">No Items.</div>'));
  else if (hits.length === 0) pop.textContent = 'No Items.';
  for (const o of hits) {
    const row = el('<div role="option" data-automation-id="menuItem"><div data-automation-id="promptOption">' + o + '</div></div>');
    row.onclick = () => {
      const list = container.querySelector('[data-automation-id="selectedItemList"]');
      if (!container.dataset.multi) list.innerHTML = '';
      list.appendChild(el(pillHtml(o)));
      box.value = ''; closeLists();
    };
    pop.appendChild(row);
  }
  if (OPTIONS.slowLists || OPTIONS.unlistedSchool) {
    const at = container.getBoundingClientRect();
    pop.style.cssText = 'position:absolute;z-index:9;background:#fff;width:600px;height:400px;left:' + (at.left + scrollX) + 'px;top:' + (at.bottom + scrollY) + 'px';
  }
  document.body.appendChild(pop);
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && OPTIONS.slowLists) closeLists();
  if (e.key !== 'Enter') return;
  wd.enters++;
  if (!e.target.matches('input[data-automation-id="searchBox"]')) return;
  const asked = e.target.value;
  if (OPTIONS.slowLists) setTimeout(() => { if (document.querySelector('[data-popup="' + e.target.id + '"]')) search(e.target, asked); }, 700);
  else search(e.target, asked);
});
document.addEventListener('focusout', (e) => {
  if (!OPTIONS.slowLists && !OPTIONS.unlistedSchool && e.target.matches('input[data-automation-id="searchBox"]')) setTimeout(() => { if (document.activeElement !== e.target) document.querySelectorAll('[data-popup="' + e.target.id + '"]').forEach((n) => n.remove()); }, 200);
});

const STEPS = ['My Information', 'My Experience', 'Application Questions', 'Voluntary Disclosures', 'Self Identify', 'Review'];
function frame(title, body, nextText) {
  closeLists();
  root.innerHTML = '<ol data-automation-id="progressBar">' + STEPS.map((s) => '<li data-automation-id="' + (s === title ? 'progressBarActiveStep' : 'progressBarInactiveStep') + '">' + s + '</li>').join('') + '</ol>' +
    '<div data-automation-id="errorBanner" hidden></div><h2>' + title + '</h2>' + body +
    '<div data-automation-id="pageFooter"><button type="button" data-automation-id="pageFooterBackButton">Back</button>' +
    '<button type="button" data-automation-id="pageFooterNextButton">' + (nextText || 'Save and Continue') + '</button></div>';
}
function save(name) {
  const values = {};
  for (const f of root.querySelectorAll('[data-automation-id^="formField-"]')) {
    const id = f.dataset.automationId.slice(10);
    const dates = f.querySelectorAll('input[role="spinbutton"]');
    const pills = f.querySelector('[data-automation-id="selectedItemList"]');
    const button = f.querySelector('button[aria-haspopup]');
    const boxes = f.querySelectorAll('input[type="checkbox"]');
    const radios = f.querySelectorAll('input[type="radio"]');
    values[id] = dates.length ? [...dates].map((d) => OPTIONS.dates === 'tiny' ? d.nextElementSibling.textContent : d.value).join('/')
      : pills ? [...pills.querySelectorAll('p')].map((p) => p.textContent).join(', ')
      : button ? button.textContent
      : boxes.length ? [...boxes].filter((b) => b.checked).map((b) => b.labels[0] && b.closest('fieldset') ? b.labels[0].textContent.trim() : 'on').join(', ')
      : radios.length ? [...radios].filter((r) => r.checked).map((r) => r.value).join(', ')
      : (f.querySelector('input, textarea') || {}).value;
  }
  wd.saved[name] = values;
}
function fail(messages, invalid) {
  const banner = root.querySelector('[data-automation-id="errorBanner"]');
  banner.hidden = false;
  banner.innerHTML = '<button type="button">Errors Found</button>' + messages.map((m) => '<div data-automation-id="errorMessage">' + m + '</div>').join('');
  if (invalid) document.getElementById(invalid).setAttribute('aria-invalid', 'true');
}
const next = (to) => { root.querySelector('[data-automation-id="pageFooterNextButton"]').onclick = to; };
const go = (name, page) => () => { save(name); root.innerHTML = '<div data-automation-id="loadingSpinner">Loading</div>'; setTimeout(page, 80); };

const pages = {
  posting() {
    wd.step = 'posting';
    root.innerHTML = '<h2>Software Engineer</h2><p>Build things.</p><button type="button" data-automation-id="adventureButton">Apply</button>';
    root.querySelector('button').onclick = () => {
      root.innerHTML = '<div role="dialog"><h3>Start Your Application</h3><button type="button">Autofill with Resume</button><button type="button" data-automation-id="applyManually">Apply Manually</button></div>';
      root.querySelector('[data-automation-id="applyManually"]').onclick = () => (sessionStorage.signedIn ? pages.info() : pages.signin());
    };
  },
  signin(revealed) {
    wd.step = 'signin';
    if (OPTIONS.socialFirst && !revealed) {
      root.innerHTML = '<h2>Sign In</h2><button type="button">Sign in with Google</button><button type="button">Sign in with LinkedIn</button><p>OR</p>' +
        '<button type="button" data-automation-id="SignInWithEmailButton">Sign in with email</button>';
      root.querySelectorAll('button').forEach((b) => { b.onclick = () => { sessionStorage.pressed = (sessionStorage.pressed || '') + b.textContent + ';'; if (b.dataset.automationId) pages.signin(true); }; });
      return;
    }
    root.innerHTML = '<h2>Sign In</h2><div><label for="e">Email Address</label><input id="e" type="text" data-automation-id="email">' +
      '<label for="p">Password</label><input id="p" type="password" data-automation-id="password">' +
      '<button type="button" data-automation-id="signInSubmitButton">Sign In</button></div><button type="button">Create Account</button>';
    root.querySelector('[data-automation-id="signInSubmitButton"]').onclick = () => { sessionStorage.signedIn = '1'; pages.info(); };
  },
  info() {
    wd.step = 'info';
    frame('My Information',
      prompt('source', 'How Did You Hear About Us?', true, ['Job Board', 'Employee Referral', 'LinkedIn', 'Other']) +
      field('candidateIsPreviousWorker', 'Have you previously worked for Acme?', true,
        '<label><input type="radio" name="prev" value="Yes">Yes</label><label><input type="radio" name="prev" value="No">No</label>', true) +
      dropdown('country', 'Country', true, ['Canada', 'United States of America'], 'United States of America') +
      text('firstName', 'First Name', true) + text('lastName', 'Last Name', true) +
      text('addressLine1', 'Address Line 1', true) + text('city', 'City', true) +
      dropdown('state', 'State', true, ['New York', 'North Carolina', 'North Dakota']) +
      text('postalCode', 'Postal Code', true) +
      dropdown('phoneType', 'Phone Device Type', true, ['Home', 'Mobile', 'Work']) +
      prompt('phoneCode', 'Country Phone Code', true, ['Canada (+1)', 'United States of America (+1)'], 'United States of America (+1)') +
      text('phoneNumber', 'Phone Number', true) + text('extension', 'Phone Extension', false));
    const phone = document.getElementById('phoneNumber');
    phone.onblur = () => { const d = phone.value.replace(/\\D/g, ''); if (d.length === 10) phone.value = '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6); };
    next(() => {
      if (!OPTIONS.lenient && !document.getElementById('addressLine1').value) return fail(['Error: The field Address Line 1 is required.'], 'addressLine1');
      go('info', pages.experience)();
    });
  },
  experience() {
    wd.step = 'experience';
    frame('My Experience',
      '<div role="group" aria-labelledby="we"><h3 id="we">Work Experience</h3><div id="jobs"></div><button type="button" data-automation-id="add-button" id="addJob">Add</button></div>' +
      '<div role="group" aria-labelledby="ed"><h3 id="ed">Education</h3><div id="schools"></div><button type="button" data-automation-id="add-button" id="addSchool">Add</button></div>' +
      '<div role="group" aria-labelledby="la"><h3 id="la">Languages</h3><button type="button">Add</button></div>' +
      '<div role="group" aria-labelledby="cv" data-automation-id="resumeSection"><h3 id="cv">Resume/CV</h3><div data-automation-id="file-upload-drop-zone">Drop file here' +
      '<button type="button" data-automation-id="select-files">Select files</button><input type="file" data-automation-id="file-upload-input-ref" style="display:none"></div><div id="files"></div></div>');
    let jobs = 0, schools = 0;
    const panel = (where, title, n, body) => {
      const p = el('<div role="group" aria-labelledby="' + where + n + '"><h4 id="' + where + n + '">' + title + ' ' + n + '</h4><button type="button" data-automation-id="panel-set-delete-button">Delete</button>' + body + '</div>');
      document.getElementById(where).appendChild(p);
      document.getElementById(where === 'jobs' ? 'addJob' : 'addSchool').textContent = 'Add Another';
    };
    const addJob = (parsed) => {
      const n = ++jobs, p = parsed || {};
      panel('jobs', 'Work Experience', n, text('jobTitle' + n, 'Job Title', true, p.title) + text('company' + n, 'Company', true, p.company) +
        text('location' + n, 'Location', false, p.location) + check('current' + n, 'I currently work here', false) +
        date('from' + n, 'From', true, ['Month', 'Year']) + date('to' + n, 'To', true, ['Month', 'Year']) +
        field('description' + n, 'Role Description', false, '<textarea id="description' + n + '">' + (p.description || '') + '</textarea>'));
      const box = document.getElementById('current' + n), to = document.querySelector('[data-automation-id="formField-to' + n + '"]');
      box.onchange = () => { if (box.checked) to.remove(); };
    };
    const addSchool = () => {
      const n = ++schools;
      panel('schools', 'Education', n, prompt('school' + n, 'School or University', true, OPTIONS.unlistedSchool ? ['Duke University', 'Wilmington University', 'University of North Carolina at Charlotte', 'Other'] : ['Duke University', 'East Carolina University', 'University of North Carolina Wilmington', 'University of North Carolina at Charlotte']) +
        dropdown('degree' + n, 'Degree', true, ['Associate Degree', "Bachelor's Degree", "Master's Degree"]) +
        prompt('field' + n, 'Field of Study', false, ['Biology', 'Computer Engineering', 'Computer Science'], '', true) +
        text('gpa' + n, 'Overall Result (GPA)', false) +
        date('first' + n, 'First Year Attended', false, ['Year']) + date('last' + n, 'To (Actual or Expected)', false, ['Year']));
    };
    document.getElementById('addJob').onclick = () => setTimeout(() => addJob(), 30);
    document.getElementById('addSchool').onclick = () => setTimeout(() => addSchool(), 30);
    const upload = root.querySelector('input[type="file"]');
    upload.onchange = () => {
      const name = upload.files[0].name;
      wd.uploads = (wd.uploads || 0) + 1;
      upload.value = '';
      document.getElementById('files').innerHTML = '<div data-automation-id="file-upload-item">' + name + '<div data-automation-id="file-upload-successful">Successfully Uploaded!</div></div>';
      // The parser's guesses: the right employer with a mangled title, then whatever else it thinks it saw.
      const guesses = [{ company: 'Ohanafy', title: 'Intern Software', location: 'Remote', description: 'garbled' }, { company: 'Phantom Co', title: 'Member' }, { company: 'Ghost LLC', title: 'Member' }];
      guesses.slice(0, OPTIONS.parsedJobs === undefined ? 1 : OPTIONS.parsedJobs).forEach(addJob);
    };
    next(go('experience', pages.questions));
  },
  questions() {
    wd.step = 'questions';
    frame('Application Questions',
      dropdown('q1', 'Are you legally authorized to work in the United States?', true, ['Yes', 'No']) +
      dropdown('q2', 'Will you now or in the future require sponsorship for employment visa status?', true, ['Yes', 'No']) +
      dropdown('q3', 'Are you at least 18 years of age?', true, ['Yes', 'No']) +
      (OPTIONS.serverRequiresNote ? field('note', 'What interests you about this role?', false, '<textarea id="note"></textarea>') : ''));
    next(() => {
      if (OPTIONS.serverRequiresNote && !document.getElementById('note').value) return fail(['Error: The role interest answer is required.'], 'note');
      go('questions', pages.disclosures)();
    });
  },
  disclosures() {
    wd.step = 'disclosures';
    frame('Voluntary Disclosures',
      dropdown('gender', 'Gender', false, ['Female', 'Male', 'I do not wish to answer']) +
      dropdown('hispanic', 'Are you Hispanic or Latino?', false, ['Yes', 'No']) +
      dropdown('veteran', 'Veteran Status', false, ['I am not a protected veteran', 'I identify as one or more of the classifications of a protected veteran', 'I do not wish to answer']) +
      check('terms', 'Yes, I have read and consent to the terms and conditions', true));
    next(() => { if (!document.getElementById('terms').checked) return fail(['Error: You must accept the terms.'], 'terms'); go('disclosures', pages.selfid)(); });
  },
  selfid() {
    wd.step = 'selfid';
    const boxes = ['Yes, I have a disability, or have had one in the past', 'No, I do not have a disability and have not had one in the past', 'I do not want to answer'];
    frame('Self Identify', '<h3>Voluntary Self-Identification of Disability</h3>' +
      dropdown('language', 'Language', true, ['English', 'Spanish'], 'English') +
      text('signName', 'Name', true) + date('signDate', 'Date', true, ['Month', 'Day', 'Year']) +
      field('disability', 'Please check one of the boxes below:', true, boxes.map((b, i) => '<div><input type="checkbox" id="dis' + i + '"><label for="dis' + i + '">' + b + '</label></div>').join(''), true));
    next(() => {
      if (!OPTIONS.lenient && !document.getElementById('signName').value) return fail(['Error: The field Name is required.'], 'signName');
      go('selfid', pages.review)();
    });
  },
  review() {
    wd.step = 'review';
    frame('Review', '<div data-automation-id="reviewJobApplicationPage"><p>Check your answers.</p></div>', 'Submit');
    next(() => { wd.submitted++; root.innerHTML = '<h2>Application Submitted</h2>'; });
  },
};
pages[OPTIONS.start || 'posting']();
`;

export function workdayFixture(options: FixtureOptions = {}): string {
  return `<!doctype html><title>Acme Careers</title><header><button type="button" aria-haspopup="listbox">English</button></header><main id="root"></main><script>const OPTIONS = ${JSON.stringify(options)};${script}</script>`;
}
