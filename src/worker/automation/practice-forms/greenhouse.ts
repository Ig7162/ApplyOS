import { ask, essay, fact, may, must, no, yes, STATES, YES_NO, type PracticeForm, type PracticeQuestion } from "./types";

/** Eleven Greenhouse postings. Menus marked `assumed` were not opened on the real page. */

const LINKEDIN = { want: ["https://www.linkedin.com/in/zelda-quimby"] } as const;
const SITE = { want: ["https://zelda-quimby.example.test"], ok: [] } as const;
const SCHOOLS = [
  "Other", "Cape Fear Community College", "Duke University", "Georgia Institute of Technology - Main Campus", "North Carolina State University at Raleigh", "University of North Carolina at Asheville",
  "University of North Carolina at Chapel Hill", "University of North Carolina at Charlotte", "University of North Carolina at Greensboro", "University of North Carolina - Wilmington", "Wilmington University",
];
const DEGREES = [
  "Associate's Degree", "Bachelor's Degree", "Doctor of Medicine (M.D.)", "Doctor of Philosophy (Ph.D.)", "Engineer's Degree", "High School", "Juris Doctor (J.D.)",
  "Master of Business Administration (M.B.A.)", "Master's Degree", "Other",
];
const DISCIPLINES = ["Accounting", "Aerospace Engineering", "Biology", "Business", "Computer Engineering", "Computer Science", "Data Science", "Electrical Engineering", "Mathematics", "Mechanical Engineering", "Other"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const COUNTRIES = ["United States +1", "Afghanistan +93", "Albania +355", "Canada +1", "India +91", "Mexico +52", "United Kingdom +44", "United States Minor Outlying Islands +1"];

const school = must("combobox", "School", { options: SCHOOLS, want: ["University of North Carolina - Wilmington"], assumed: true });
const degree = must("combobox", "Degree", { options: DEGREES, want: ["Bachelor's Degree"] });
const discipline = must("combobox", "Discipline", { options: DISCIPLINES, want: ["Computer Science"], assumed: true });
const endMonth = must("combobox", "End date month", { options: MONTHS, want: ["December"] });
const endYear = must("text", "End date year", { want: ["2026"] });
const startMonth = must("combobox", "Start date month", { options: MONTHS, want: ["August"] });
const startYear = must("text", "Start date year", { want: ["2022"] });
const YEARS_USED = ["0", "1", "2", "3", "4", "5+"];
const HEARD = { options: ["LinkedIn", "Company Website", "Career Fair", "Employee Referral", "Other"], want: ["LinkedIn"], assumed: true } as const;

function top(o: { preferred?: boolean; phone?: boolean; location?: boolean; cover?: boolean } = {}): PracticeQuestion[] {
  const phone = o.phone === false ? may : must;
  return [
    must("text", "First Name", { want: ["Zelda"] }),
    must("text", "Last Name", { want: ["Quimby"] }),
    ...(o.preferred ? [may("text", "Preferred First Name", { want: ["Zelda"] })] : []),
    must("email", "Email", { want: ["zelda@example.test"] }),
    phone("combobox", "Country", { options: COUNTRIES, want: ["United States +1"] }),
    phone("tel", "Phone", { want: ["+1 910-555-0188"] }),
    ...(o.location === false ? [] : [must("location", "Location (City)", { options: ["Wilmington, North Carolina, United States", "Wilmington, Delaware, United States"], want: ["Wilmington, North Carolina, United States"] })]),
    must("file", "Resume/CV", { want: ["resume.pdf"] }),
    ...(o.cover === false ? [] : [may("file", "Cover Letter", fact)]),
  ];
}

const selfId: PracticeQuestion[] = [
  may("combobox", "Gender", { eeo: true, options: ["Male", "Female", "Decline To Self Identify"], want: ["Female"] }),
  may("combobox", "Are you Hispanic/Latino?", { eeo: true, options: ["Yes", "No", "Decline To Self Identify"], want: ["No"] }),
  may("combobox", "Veteran Status", {
    eeo: true, options: ["I am not a protected veteran", "I identify as one or more of the classifications of a protected veteran", "I don't wish to answer"], want: ["I am not a protected veteran"],
  }),
];

const IMMIGRATION = "by our company to attain or maintain your employment eligibility (e.g., H-1B, E-3, TN, O-1, STEM OPT, or any immigration work authorization requiring a written submission from the company to a government agency)?";

export const GREENHOUSE_FORMS: readonly PracticeForm[] = [
  {
    site: "greenhouse", company: "ZipRecruiter", read: "2026-12-27",
    questions: [
      ...top({ cover: false }), school, degree,
      must("combobox", "What archetype are you most closely aligned with?", { options: ["Full Stack", "Big Data", "Machine Learning"], want: ["Full Stack"] }),
      must("text", "What school are you currently attending / did you graduate from?", { want: ["University of North Carolina Wilmington"] }),
      must("combobox", "When is your anticipated graduation date?", { options: ["Before December 2026", "December 2026", "Spring 2027", "Summer 2027 or later"], want: ["December 2026"], assumed: true }),
      must("combobox", "Are you open to relocation to Santa Monica, CA?", yes),
      must("combobox", "Are you legally authorized to work in the United States for our Company?", yes),
      must("combobox", "Will you now, or in the future, require sponsorship (i.e. H-1B visa, etc.) to legally work in the U.S.?", no),
      may("combobox", "How did you hear about this opportunity?", HEARD),
      ...selfId,
    ],
  },
  {
    site: "greenhouse", company: "Scale AI", read: "2026-12-27",
    questions: [
      ...top({ preferred: true }), school, degree,
      may("combobox", "Start date month", { options: MONTHS, want: ["August"] }), must("text", "Start date year", { want: ["2022"] }), may("text", "End date year", { want: ["2026"] }),
      may("text", "LinkedIn Profile", LINKEDIN), may("text", "Website", SITE),
      must("combobox", "I confirm that my graduation date will be either Fall 2026 or Spring 2027", yes),
      ...selfId,
    ],
  },
  {
    site: "greenhouse", company: "Freeform", read: "2026-12-27",
    questions: [
      ...top(), school, degree, discipline,
      must("text", "LinkedIn Profile", LINKEDIN), may("text", "Website/Portfolio", SITE),
      must("combobox", "How did you hear about us?", HEARD),
      must("combobox", "What is your strongest coding language?", { options: ["C", "C++", "Java", "JavaScript", "Python", "Rust", "Other"], want: ["Python"], assumed: true }),
      must("text", "GPA (Undergraduate)", { want: ["3.6"] }), may("text", "GPA (Graduate)", fact), may("text", "GPA (Doctorate)", fact),
      must("text", "SAT Score", fact), must("text", "ACT Score", fact), may("text", "GRE Score", fact),
      may("checkboxes", "Are you a member of any of these student groups?", {
        ...fact, options: ["FSAE", "FSAE Electric", "BAJA FSAE", "Motorsports", "Solar Car", "Aero Club", "Robotics Club", "Rocket Club", "Liquid Propulsion Club", "Drone/UAV Club", "Hyperloop", "Hackathon", "Other Student Group(s)"],
      }),
      must("combobox", "Are you open to working onsite 5 days a week?", yes),
      must("combobox", "Are you currently based in the Los Angeles area or willing to relocate to the Los Angeles area?", yes),
      must("combobox", "Citizenship Status", { options: ["U.S. Citizen", "U.S. Permanent Resident", "Refugee or Asylee", "Other"], want: ["U.S. Citizen"], assumed: true }),
      may("text", 'If "Other", please explain:', fact),
      ...selfId,
    ],
  },
  {
    site: "greenhouse", company: "Perpay", read: "2026-12-27",
    questions: [
      ...top({ location: false }), school, degree, discipline, endMonth, endYear,
      must("text", "LinkedIn Profile", LINKEDIN),
      must("combobox", "I understand this is an in-person role in Philadelphia, PA.", { options: YES_NO, want: ["Yes"], assumed: true }),
      must("combobox", "How did you hear about us?", HEARD),
      must("combobox", "Did you attend a fall career fair?", ask),
      must("textarea", "What excites you about this opportunity?", essay),
      must("combobox", "Do you have a personal project you're proud of that you'd like to share?", ask),
      may("text", "If you have a personal project, share the link and tell us about it!", { yours: "essay" }),
      must("textarea", "Describe a situation and your response to it that shows how you demonstrate a high level of grit.", essay),
      must("textarea", "Tell us about a time you took full ownership of a challenging moment (outside of your schoolwork), and saw it through to the end.", essay),
      must("combobox", "Will you now or in the future require sponsorship for employment visa status?", no),
      must("combobox", "Are you legally authorized to work in the United States on a full-time basis?", yes),
    ],
  },
  {
    site: "greenhouse", company: "Anduril", read: "2026-12-27", paraphrased: true,
    questions: [
      ...top({ preferred: true, phone: false, location: false }), school, degree, discipline, endMonth, endYear,
      may("text", "LinkedIn Profile", LINKEDIN), may("text", "Website", SITE),
      must("combobox", "CLEARANCE ELIGIBILITY - This position may require eligibility to obtain and maintain a U.S. security clearance. Do you presently hold an active U.S. security clearance, or are you eligible to obtain and maintain a U.S. security clearance?", { ...ask, ok: ["Yes"] }),
      must("combobox", "If you have held a U.S. security clearance in the past, what clearance level have you held?", { ...fact, options: ["Confidential", "Secret", "Top Secret", "TS/SCI", "N/A"], ok: ["N/A"], assumed: true }),
      must("combobox", 'EXPORT CONTROLS - This position may require access to export-controlled information. Are you any of the following "protected individual(s)" as defined in the Immigration and Naturalization Act, 8 U.S.C. 1324b(a)(3)?', {
        options: ["U.S. Citizen", "U.S. Permanent Resident", "Refugee or Asylee", "None of the above"], want: ["U.S. Citizen"], assumed: true,
      }),
      must("combobox", "U.S. WORK AUTHORIZATION - Are you authorized to work in the United States?", yes),
      must("combobox", "Will you require sponsorship from Anduril for employment now or in the future (e.g, H1B visa)?", no),
      must("combobox", "U.S. Person status and/or clearance eligibility is required for this position. Are you eligible to meet this requirement?", { ...ask, ok: ["Yes"] }),
      must("combobox", "HISTORY WITH ANDURIL - Have you previously applied to a position at Anduril?", no),
      must("combobox", "Have you ever been employed by Anduril or any company that Anduril has acquired?", no),
      must("combobox", "CONFLICT OF INTEREST - Do you currently, or have you in the last 5 years, worked for the US government and had oversight or similar responsibility over Anduril's business or other interests?", no),
      must("combobox", "What is your top location preference?", { options: ["Costa Mesa, CA", "Seattle, WA", "Boston, MA", "Washington, DC", "Atlanta, GA"], ...fact, assumed: true, ok: ["Costa Mesa, CA", "Seattle, WA", "Boston, MA", "Washington, DC", "Atlanta, GA"] }),
      must("combobox", "Do you have a minimum of 3 months - 2 years of technical work to include technical internship and able to start full time in 2027?", { ...ask, ok: ["Yes"] }),
      must("combobox", "How did you hear about Anduril?", HEARD),
      may("text", "If other, please specify", fact),
      ...selfId,
    ],
  },
  {
    site: "greenhouse", company: "Sigma Computing", read: "2026-12-27", paraphrased: true,
    questions: [
      ...top({ preferred: true, cover: false }), school, degree, endMonth, endYear,
      must("combobox", "Personal Pronouns", { options: ["She/Her", "He/Him", "They/Them", "Prefer not to say"], want: ["They/Them"], assumed: true }),
      may("text", "LinkedIn Profile", LINKEDIN), may("textarea", "Additional information", essay),
      must("combobox", "Are you open to working onsite 4 days a week in the San Francisco or New York office?", yes),
      must("combobox", "I have read the privacy notice and confirm that the information in this application is true and complete.", { options: ["I agree", "I do not agree"], want: ["I agree"], assumed: true }),
      must("combobox", "Would you require a new H-1B sponsorship to work with us?", no),
      must("text", "What is your current visa status?", { want: ["U.S. Citizen", "US citizen", "U.S. citizen"], help: "Please write U.S. Citizen or the specific visa you hold." }),
      ...selfId,
    ],
  },
  {
    site: "greenhouse", company: "DoorDash", read: "2026-12-27",
    questions: [
      ...top(), school, degree, must("text", "LinkedIn Profile", LINKEDIN),
      must("combobox", "Are you legally authorized to work in the United States?", yes),
      must("combobox", `Will you now require immigration sponsorship ${IMMIGRATION}`, no),
      must("combobox", `Will you in the future require immigration sponsorship ${IMMIGRATION}`, no),
      must("combobox", "Have you worked at DoorDash?", {
        help: 'Please Note: Previous corporate employees should select "I am a previous employee"',
        options: ["I am a previous employee", "I am a previous contractor", "I am a previous DoorDash Dasher", "I am a current contractor", "I am a current DoorDash Dasher", "I am a current DoorDash employee", "I have not worked at DoorDash"],
        want: ["I have not worked at DoorDash"],
      }),
      must("combobox", "Please confirm your graduation date:", {
        options: ["September to December 2026", "January to March 2027", "April to July 2027", "Before September 2026", "September 2027 or later"], want: ["September to December 2026"],
      }),
      must("combobox", "Do you have over 2 years of industry work experience (non-internship experience)?", no),
      must("combobox", "How many software engineering or closely related technical internships have you completed?", { ...fact, options: ["1 internship", "2+ internships"], ok: ["1 internship"] }),
      must("combobox", "Have you received a competitive academic scholarship, fellowship, or academic honor?", ask),
      must("checkboxes", "Select all locations you would be open to being placed:", {
        options: ["San Francisco, CA", "Sunnyvale, CA", "Seattle, WA", "New York, NY", "Los Angeles, CA"], want: ["San Francisco, CA", "Sunnyvale, CA", "Seattle, WA", "New York, NY", "Los Angeles, CA"],
      }),
      must("combobox", "Please indicate your most recent GPA", { options: ["3.75+", "3.4 - 3.70", "Below 3.4"], want: ["3.4 - 3.70"] }),
      must("checkboxes", "Which technical domains are you most interested in?", { options: ["Backend", "Frontend", "Mobile iOS", "Mobile Android", "Data Engineering", "Machine Learning"], want: ["Backend", "Frontend"] }),
      must("checkboxes", "Which engineering organizations are you most interested in? Please select up to 3 preferences. We'll use your selections to help inform team matching later in the interview process.", {
        ...fact, options: ["Foundations", "Money", "DashOS", "Dasher & Logistics", "Merchant & Consumer Platform", "Operational Excellence", "New Verticals", "Marketplace", "Ads & Promotions", "Platform Services", "Launchpad & AI Research"],
      }),
      must("combobox", "Applicant Privacy Acknowledgement", {
        ...yes, help: "This is an overview of how we process your personal information. Read the Applicant Privacy Notice and confirm that you have read and understand the content.",
      }),
      must("combobox", "Would you like to receive communications via SMS and/or WhatsApp to the number provided about your application process? Message & data rates may apply and message frequency may vary. If you select no, we will only communicate with you via email and/or telephone calls. If you select yes and change your mind, you can always reply STOP to opt out.", yes),
      must("combobox", "How would you describe your gender?", { eeo: true, options: ["Man", "Woman", "Non-binary", "I don't wish to answer"], want: ["Woman"], assumed: true }),
      must("combobox", "Race (Please select one option that best describes how you identify)", { eeo: true, options: ["Asian", "Black or African American", "Hispanic or Latinx", "White", "Two or More Races", "I don't wish to answer"], want: ["White"], assumed: true }),
      must("combobox", "Protected Veteran Status", { eeo: true, options: ["I am not a protected veteran", "I identify as a protected veteran", "I don't wish to answer"], want: ["I am not a protected veteran"], assumed: true }),
      must("combobox", "Would you say you have a disability?", { eeo: true, options: ["Yes", "No", "I don't wish to answer"], want: ["No"], assumed: true }),
    ],
  },
  {
    site: "greenhouse", company: "Everpure", read: "2026-12-27",
    questions: [
      ...top({ preferred: true }), may("combobox", "School", { ...school }), may("combobox", "Degree", { ...degree }), may("combobox", "Discipline", { ...discipline }), endMonth, endYear,
      must("combobox", "Have you previously worked for Everpure (formerly Pure Storage)?", no),
      may("text", "LinkedIn Profile", LINKEDIN), may("text", "How did you hear about this job?", { want: ["LinkedIn"] }),
      must("checkboxes", "Personal Information Policy", { options: ["Acknowledge/Confirm"], want: ["Acknowledge/Confirm"], help: "Wonder how or why Pure collects or uses any information you provide? Read the Applicant & Candidate Personal Information Protection Notice." }),
      must("combobox", "Does the deemed export rule affect your employment by Everpure?", { ...ask, ok: ["No"], help: "U.S. export law restricts employing citizens of sanctioned nations." }),
      must("combobox", "Are you authorized to work in the country you are applying to work in?", yes),
      must("combobox", "Will you now or in the future require sponsorship for employment visa status?", no),
      must("combobox", "Are you able to work in-person from this location if selected?", { ...yes, help: "This position will be assigned to the Santa Clara, CA office." }),
      ...selfId,
    ],
  },
  {
    site: "greenhouse", company: "Authentic", read: "2026-12-27",
    questions: [
      must("text", "First Name", { want: ["Zelda"] }), must("text", "Last Name", { want: ["Quimby"] }), may("text", "Preferred First Name", { want: ["Zelda"] }), must("email", "Email", { want: ["zelda@example.test"] }),
      may("combobox", "Country", { options: COUNTRIES, want: ["United States +1"] }), may("tel", "Phone", { want: ["+1 910-555-0188"] }), may("file", "Resume/CV", { want: ["resume.pdf"] }),
      must("text", "LinkedIn", LINKEDIN), may("text", "Github", { want: ["https://github.com/zelda-quimby"] }),
      must("combobox", "Are you currently in NYC, or willing to relocate to NYC?", yes),
    ],
  },
  {
    site: "greenhouse", company: "Bluestaq", read: "2026-12-27", paraphrased: true,
    questions: [
      ...top({ preferred: true, location: false }), school, degree, may("combobox", "Discipline", { ...discipline }), startMonth, startYear, endMonth, endYear, may("text", "LinkedIn Profile", LINKEDIN),
      must("combobox", "Are you a recent graduate in Computer Science, Mathematics, Cybersecurity, Artificial Intelligence, Machine Learning, Aerospace and Electrical Engineering, or related fields, or will you graduate by December 31, 2026?", yes),
      must("combobox", "This position may require the ability to obtain a U.S. security clearance, for which the U.S. Government requires U.S. citizenship. Are you currently a U.S. Citizen?", yes),
      must("combobox", "Do you currently hold a DOD Secret or Top Secret security clearance?", no),
      must("combobox", "Have you ever been convicted of a felony?", ask),
      must("combobox", "Are you able to work on-site at our Colorado Springs, CO office?", yes),
      must("combobox", "How did you hear about us?", HEARD),
      must("text", "Where are you currently located?", { help: "City, State", want: ["Wilmington, NC", "Wilmington, North Carolina"] }),
      ...selfId,
    ],
  },
  {
    site: "greenhouse", company: "Gelber Group", read: "2026-12-27", paraphrased: true,
    questions: [
      ...top({ location: false }), startYear, endYear, must("text", "LinkedIn Profile", LINKEDIN),
      must("combobox", "Are you authorized to work lawfully in the United States for Gelber Group?", {
        ...yes, help: "In compliance with Federal Law, all persons hired will be required to verify identity and eligibility to work in the United States and to complete the Form I-9 at the start of employment.",
      }),
      must("combobox", 'Will you now or at any point in the future require Gelber Group to commence ("sponsor") an immigration case in order to employ you (for example, H-1B or other employment-based visa)?', no),
      must("combobox", "How did you hear about this job?", HEARD),
      may("text", 'If you selected "other" please type in your answer. Please provide any extra details, such as the name of who referred you.', fact),
      must("combobox", "Approximately how many years have you used C# professionally?", { ...fact, options: YEARS_USED, ok: ["0"], assumed: true }),
      must("combobox", "Approximately how many years have you used C++ or Java professionally?", { ...fact, options: YEARS_USED, ok: ["0"], assumed: true }),
      must("checkboxes", "Which of the following have you personally done in a professional software engineering role? Select all that apply", {
        ...fact,
        options: [
          "Developed a multithreaded application", "Debugged concurrency or synchronization issues", "Diagnosed production issues using logs/metrics/debuggers", "Designed or consumed network APIs", "Worked with streaming or event-driven data",
          "Written SQL queries against a production database", "Profiled application performance", "Supported a production application while it was actively being used", "Written automated unit/integration tests", "None of the above",
        ],
      }),
      may("combobox", "How many years of experience do you have with SQL?", { ...fact, options: YEARS_USED, assumed: true }),
      must("textarea", "Why are you interested in this role at Gelber Group?", essay),
      must("checkboxes", "Which of the following best describes your experience doing professional software development supporting financial services firms? Select all that apply.", {
        ...fact,
        options: [
          "Proprietary trading firm", "Hedge fund or asset manager", "Broker-dealer", "Futures commission merchant (FCM)", "Exchange or clearing organization", "Investment bank", "Fintech serving capital markets",
          "Financial regulator (SEC, CFTC, FINRA, exchange, etc.)", "None of the Above",
        ],
      }),
      must("combobox", "Are you willing to work a minimum of 3 days per week from Gelber's offices in Chicago, IL?", yes),
      must("combobox", "Do you currently reside within commuting distance of our Headquarters in Chicago, IL?", no),
      must("combobox", "In which U.S. state do you currently reside?", { options: STATES, want: ["North Carolina"], assumed: true }),
      must("text", "What is your desired base salary (USD)?", { want: ["90000"] }),
      must("text", "What is your desired total compensation (USD)?", { want: ["90000"] }),
    ],
  },
];
