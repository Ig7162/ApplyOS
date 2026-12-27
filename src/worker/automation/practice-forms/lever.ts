import { ask, essay, fact, may, must, no, yes, STATES, YES_NO, type PracticeForm, type PracticeKind, type PracticeQuestion } from "./types";

/** Thirteen Lever postings: the standard top of the page, then each company's own cards. */

const LINKEDIN = { want: ["https://www.linkedin.com/in/zelda-quimby"] } as const;
const GITHUB = { want: ["https://github.com/zelda-quimby"] } as const;
const SITE = { want: ["https://zelda-quimby.example.test"] } as const;

type Need = "phone" | "location" | "company";
function top(needs: readonly Need[] = [], resume: "required" | "optional" = "required"): PracticeQuestion[] {
  const rule = (n: Need) => (needs.includes(n) ? must : may);
  return [
    (resume === "required" ? must : may)("file", "Resume/CV", { want: ["resume.pdf"] }),
    must("text", "Full name", { want: ["Zelda Quimby"] }),
    must("email", "Email", { want: ["zelda@example.test"] }),
    rule("phone")("tel", "Phone", { want: ["+1 910-555-0188"] }),
    rule("location")("location", "Current location", { options: ["Wilmington, NC, USA", "Wilmington, DE, USA"], want: ["Wilmington, NC, USA"] }),
    rule("company")("text", "Current company", { want: ["Harbor Labs"] }),
  ];
}
const links = (...names: Array<"LinkedIn" | "GitHub" | "Portfolio" | "Twitter" | "Other">): PracticeQuestion[] =>
  names.map((n) => may("text", n === "Other" ? "Other website" : `${n} URL`, n === "LinkedIn" ? LINKEDIN : n === "GitHub" ? GITHUB : n === "Portfolio" ? SITE : { ...fact, ok: ["https://zelda-quimby.example.test"] }));

const selfId: PracticeQuestion[] = [
  may("select", "Gender", { eeo: true, options: ["Male", "Female", "Decline to self-identify"], want: ["Female"] }),
  may("select", "Race", {
    eeo: true,
    options: [
      "Hispanic or Latino", "White (Not Hispanic or Latino)", "Black or African American (Not Hispanic or Latino)", "Native Hawaiian or Other Pacific Islander (Not Hispanic or Latino)",
      "Asian (Not Hispanic or Latino)", "American Indian or Alaska Native (Not Hispanic or Latino)", "Two or More Races (Not Hispanic or Latino)", "Decline to self-identify",
    ],
    want: ["White (Not Hispanic or Latino)"],
  }),
  may("select", "Veteran status", { eeo: true, options: ["I am a veteran", "I am not a veteran", "Decline to self-identify"], want: ["I am not a veteran"] }),
];
const boxes: PracticeKind = "checkboxes";

export const LEVER_FORMS: readonly PracticeForm[] = [
  {
    site: "lever", company: "Palantir", read: "2026-12-27",
    questions: [
      ...top(["location"]), ...links("LinkedIn", "GitHub", "Portfolio"),
      must(boxes, "Language Skill(s) (Check all that apply)", { options: ["English (ENG)", "Spanish (SPA)", "French (FRA)", "German (DEU)", "Japanese (JPN)", "Other"], want: ["English (ENG)"] }),
      may("text", "Preferred Name | What would you like us to call you?", { want: ["Zelda"] }),
      may("text", "Name Pronunciation | How do you pronounce your name?", fact),
      must("radio", "Do you have any, or anticipate any upcoming offer deadlines?", no),
      may(boxes, "If so, what are the dates?", { ...fact, options: ["January 1-15", "January 16-31", "February 1-15", "February 16-28"] }),
      may("text", "What is your anticipated start date? (Month/Year)", { want: ["January 11, 2027", "January 2027", "01/2027"] }),
      must(boxes, "What are your preferred office location(s) to work from in addition to the location you are applying to? Select 1-3 from below.", {
        options: ["New York, NY", "Washington, DC", "Palo Alto, CA", "Seattle, WA", "Denver, CO"], want: ["New York, NY"],
      }),
      must("text", "Insert other preferred location(s) and/or further context on preference. Note: we are not offering fully remote work at this time for this opportunity.", { ...fact, ok: ["New York, San Francisco, Raleigh"] }),
      must("radio", "Are you legally authorized to work in the country for which you are applying?", yes),
      must("radio", "Will you now or in the future require sponsorship for employment visa status (e.g., H-1B, etc.)?", no),
      must("text", "High School Name", fact),
      must("select", "Year of High School Graduation", { ...fact, options: ["2020", "2021", "2022", "2023", "2024", "2025", "2026", "2027", "2028", "2029", "2030", "Other"] }),
      must("select", 'Which university are you currently attending or did you last attend? Please select "Other (School Not Listed)" if your school is not listed.', {
        options: ["Duke University", "North Carolina State University", "University of North Carolina at Chapel Hill", "University of North Carolina at Charlotte", "University of North Carolina at Wilmington", "Other (School Not Listed)"],
        want: ["University of North Carolina at Wilmington"], assumed: true,
      }),
      ...selfId,
    ],
  },
  {
    site: "lever", company: "Shield AI", read: "2026-12-27",
    questions: [
      ...top(), ...links("LinkedIn", "Twitter", "GitHub", "Portfolio", "Other"),
      must("radio", "Are you authorized to work in the United States?", yes),
      must("radio", "Will you require sponsorship for employment now or in the future?", no),
      may("text", "If yes, what type of sponsorship?", fact),
      must("radio", "This position may require access to information and technology that is subject to export controls, such as EAR. Are you any of the following?", {
        options: ["A United States Citizen", "A lawful permanent resident of the United States (i.e. Greencard holder)", "A protected individual", "Other"], want: ["A United States Citizen"],
      }),
      may("textarea", 'If you selected "A protected Individual" OR "Other", please explain', fact),
      must("radio", "Are there any reasons why you would not be able to fully contribute in support of the U.S. military and allied forces?", { ...fact, options: ["Yes", "No", "Other"] }),
      may("textarea", "If you would like to expand on your answer, please do so here", fact),
      must("select", "How did you hear about us?", {
        options: ["Campus visit", "LinkedIn Post", "LinkedIn Sponsored Job/Ad", "Industry Conference", "Twitter/X", "Instagram", "Referral", "Handshake", "Other"], want: ["LinkedIn Post", "LinkedIn Sponsored Job/Ad"],
      }),
      may("text", 'If "Industry Conference" or "Other," please provide more details:', fact),
      must("text", "Please state your full legal name:", { want: ["Zelda Quimby"] }),
      must("radio", "Are you a transitioning service member?", { ...fact, options: ["No", "Yes"], ok: ["No"] }),
      may("radio", "If yes, what partnership program are you working with?", { ...fact, options: ["Hiring our Heroes", "NextOp", "Skillbridge general (no program)"] }),
      may("text", "If other, please provide further details", fact),
      may("text", "When are you available to start your fellowship?", { want: ["January 11, 2027"] }),
      may("text", "When are you available for full time work?", { want: ["January 11, 2027"] }),
      must("text", "What full time job(s) are you applying for?", fact),
      must("select", "Are you local to or willing to relocate?", yes),
      may(boxes, "What office(s) would you be willing to relocate to? (Select all that apply)", {
        options: ["San Diego, California", "Dallas, Texas", "Washington, DC", "Boston, MA", "International", "San Francisco, California", "Seattle, Washington"],
        want: ["San Diego, California", "Dallas, Texas", "Washington, DC", "Boston, MA", "San Francisco, California", "Seattle, Washington"],
      }),
      may("text", "If you selected international, what location(s)?", fact),
      must("radio", "Did you see a LinkedIn post that encouraged or inspired you to apply for this role?", ask),
      ...selfId,
    ],
  },
  {
    site: "lever", company: "Dream Games", read: "2026-12-27",
    questions: [
      ...top([], "optional"), must("text", "LinkedIn URL", LINKEDIN),
      must("text", "What is your expected graduation date from your major? (MM/YYYY)", { want: ["12/2026"] }),
      must(boxes, "Privacy Policy", {
        options: ["I read the Statement of Personal Data Protection Law, and I confirm the processing of my information for my application as described in the Consent Letter."],
        want: ["I read the Statement of Personal Data Protection Law, and I confirm the processing of my information for my application as described in the Consent Letter."],
      }),
    ],
  },
  {
    site: "lever", company: "Ivo", read: "2026-12-27",
    questions: [
      ...top(["phone", "location"]), must("text", "LinkedIn URL", LINKEDIN), may("text", "Website/Portfolio URL", SITE),
      may("textarea", "Why do you want to work at Ivo? Please answer in your own words.", essay),
      may("textarea", "Describe something impressive you've built or done so far in your life. Please answer in your own words.", essay),
    ],
  },
  {
    site: "lever", company: "Wayground", read: "2026-12-27", abroad: true,
    questions: [
      ...top(["phone", "location", "company"]), must("text", "LinkedIn URL", LINKEDIN),
      must("textarea", "Share a link to something you have built and proud of. Share a GitHub repo or live demo", essay),
      must("textarea", "What was the most challenging technical problem you faced while building it, and how did you solve it? (Keep it within 100 words.)", essay),
      must("textarea", "Have you built anything using AI (LLMs, AI APIs, agents, etc.)? Share a project link and briefly explain", essay),
      must("textarea", "Are you available for a full-time, 6-month internship, working from our Bangalore office five days a week? Also mention your earliest possible joining date.", fact),
    ],
  },
  {
    site: "lever", company: "Veeva", read: "2026-12-27", paraphrased: true,
    questions: [
      ...top(), may("text", "LinkedIn URL", LINKEDIN),
      must("file", "Please attach your most recent transcript", fact),
      must("radio", "Do you have the unrestricted right to work in the United States?", yes),
      must("radio", "Will you now or in the future require sponsorship for employment visa status?", no),
      may("textarea", "Why are you interested in Veeva?", essay), may("textarea", "Tell us about a project you are proud of", essay),
      must("select", "How did you hear about Veeva", { options: ["Recruiting Event", "Outreach by Recruiter/Hiring Team", "LinkedIn", "University Job Board", "WayUp", "Other"], want: ["LinkedIn"] }),
      must("select", "Which college do you attend or did you graduate from?", { options: ["Duke University", "UNC Chapel Hill", "UNC Wilmington", "Other"], want: ["UNC Wilmington"], assumed: true }),
      must("select", "Field of study", { options: ["Computer Engineering", "Computer Science", "Information Systems", "Mathematics", "Other"], want: ["Computer Science"], assumed: true }),
      may("text", "If other, please enter your field of study", fact),
      must("radio", "Overall GPA", { options: ["3.7 - 4.0", "3.4 - 3.69", "3.0 - 3.39", "2.7 - 2.99", "Below 2.7"], want: ["3.4 - 3.69"] }),
      must("radio", "Expected graduation date", { options: ["December 2027 or later", "Spring 2027", "December 2026", "Spring 2026", "December 2025", "Spring 2025 or earlier"], want: ["December 2026"] }),
      must("radio", "How many years of full-time post-graduate experience do you have?", { options: ["0 years", "1-2 years", "more than 2 years"], want: ["0 years"] }),
      must("radio", "Are you able to work from our Pleasanton office 4 days a week for the first two years?", yes),
      must("textarea", "Please rank the roles you are interested in", fact),
      must(boxes, "Which parts of the tech stack are you most interested in? Select up to three", { options: ["Front-end", "Back-end", "Full-stack", "Mobile (iOS or Android)", "DevOps", "Performance", "Not sure yet"], want: ["Back-end", "Full-stack"] }),
      must("text", "What are your top three programming languages, ranked?", { ...fact, ok: ["Python"] }),
      must(boxes, "Stay connected", { options: ["I acknowledge that Veeva may contact me about my application"], want: ["I acknowledge that Veeva may contact me about my application"] }),
      ...selfId,
      may("checkbox", "Veeva may contact me about future job opportunities", { ...fact, ok: ["checked"] }),
    ],
  },
  {
    site: "lever", company: "Valkyrie Trading", read: "2026-12-27",
    questions: [
      ...top(["phone"]), ...links("LinkedIn", "Twitter", "GitHub", "Portfolio", "Other"),
      must("text", "What is your desired start date?", { want: ["January 11, 2027"] }),
      must("radio", "How many years of full-time work experience do you have?", { options: ["0-1 year", "1-2 years", "2-3 years", "3+ years"], want: ["0-1 year"] }),
      must(boxes, "What type of work environment are you seeking?", { options: ["In-person", "Hybrid", "Fully remote"], want: ["In-person", "Hybrid", "Fully remote"] }),
      must("radio", "What is your highest degree earned (or expected prior to start date)?", {
        options: ["High School/GED", "Associate's Degree", "Bachelor's Degree", "Master's Degree", "Doctorate / PhD", "Other / Professional Degree"], want: ["Bachelor's Degree"],
      }),
      must("select", "Which institution granted (or will grant) this degree?", {
        options: ["Duke University", "North Carolina State University", "University of North Carolina at Chapel Hill", "University of North Carolina at Charlotte", "University of North Carolina at Wilmington"], want: ["University of North Carolina at Wilmington"], assumed: true,
      }),
      may("textarea", "Why are you interested in joining Valkyrie's team?", essay),
      may("text", "How did you hear about us?", { want: ["LinkedIn"] }),
      may("textarea", "Do you have any questions for us?", essay),
      may("text", "What are your expectations for total annual compensation (including base salary, bonus)?", { ...fact, ok: ["90000", "$90,000", "90,000"] }),
      may("textarea", "Do you have any upcoming decision deadlines or active offer timelines we should be aware of?", { want: ["No"] }),
      must("radio", "Are you currently authorized to work in the United States for any employer, without the need for a company-sponsored visa?", yes),
      must("radio", "Will you now, or at any point in the future, require the Company to commence, sign, or support any immigration petition on your behalf?", no),
      must(boxes, "I certify that all responses in this application are true and complete", { options: ["I affirm and agree"], want: ["I affirm and agree"] }),
      may("file", "Unofficial transcript", fact),
    ],
  },
  {
    site: "lever", company: "World View", read: "2026-12-27",
    questions: [
      ...top(["phone", "location"]), ...links("LinkedIn", "Twitter", "GitHub", "Portfolio"),
      may("radio", "Are you legally authorized to work in the United States for any employer?", yes),
      may("radio", "Will you now or will you in the future require employment visa sponsorship?", no),
      ...selfId,
    ],
  },
  {
    site: "lever", company: "Omnidian", read: "2026-12-27", abroad: true,
    questions: [
      ...top(["phone"]), must("text", "LinkedIn URL", LINKEDIN),
      must(boxes, "Are you legally authorized to work in India without sponsorship?", { ...fact, options: YES_NO }),
      must(boxes, "Do you currently live in India?", no),
      must(boxes, "Are you living in or willing to relocate to Bangalore, India?", { ...fact, options: YES_NO }),
      must(boxes, "How would you describe your level of English?", { ...fact, options: ["Basic", "Conversational", "Fluent", "Native"] }),
      must(boxes, "How many years of experience do you have with software engineering?", {
        options: ["Less than 6 months", "6 mos - 2 years", "2-4 years", "4-7 years", "7-10 years", "10-15 years", "15+ years"], want: ["6 mos - 2 years"],
      }),
      must(boxes, "This role is located in Bangalore. Are you there or able to relocate?", { ...fact, options: ["Yes, I am in Bangalore currently or able to relocate myself.", "No, that is not ideal", "Maybe"] }),
      must(boxes, "This is a hybrid role. Are you comfortable working from the office?", { options: ["Yes, not a problem!", "No, that is not ideal", "Maybe"], want: ["Yes, not a problem!"] }),
      may("textarea", "What interests you about Omnidian?", essay),
      ...selfId,
    ],
  },
  {
    site: "lever", company: "SEP", read: "2026-12-27", paraphrased: true,
    questions: [
      ...top(["phone", "location"]),
      must("text", "What is your compensation expectation?", { want: ["90000"] }),
      must("text", "How did you hear about us?", { want: ["LinkedIn"] }),
      must("text", "Years of relevant experience?", { want: ["Less than 1 year"] }),
      must("select", "Are you authorized to work in the US?", yes),
      must("select", "Do you now or will you ever require sponsorship for a work visa?", {
        options: [
          "I require sponsorship to work in the US at this time", "I do not and will not require sponsorship at any point in the future in order to work in the US",
          "I am in the process of obtaining permanent work authorization but the process is not complete", "I do not require sponsorship right now, but will at some point in the future",
        ],
        want: ["I do not and will not require sponsorship at any point in the future in order to work in the US"],
      }),
      must("select", "Does your work authorization now, or will it in the future, involve CPT (Curricular Practical Training) or OPT (Optional Practical Training)?", { ...ask, ok: ["No"] }),
      must("select", "SEP headquarters is in Westfield, IN. We believe we do our best work together - so, this is not a remote role. Are you able to work from our Westfield, IN headquarters?", yes),
      must("text", "If you are accepted for this in-person position, what city will you be working from?", fact),
      must("textarea", "We're curious \u2014 how have AI tools shown up in your work, studies, or personal projects over the past six months?", essay),
      may("textarea", "We'd love to know more about what makes you, you!", essay),
      must("text", "If you are accepted for this 2027 position, when would you be hoping to start?", { want: ["January 11, 2027"] }),
      ...selfId.slice(0, 2),
      may("select", "Veteran status", {
        eeo: true, options: ["I identify as one or more of the classifications of protected veteran listed above", "I am not a protected veteran", "I decline to self-identify for protected veteran status"], want: ["I am not a protected veteran"],
      }),
    ],
  },
  {
    site: "lever", company: "Laminar", read: "2026-12-27",
    questions: [
      ...top(["phone"]), ...links("LinkedIn", "Twitter", "GitHub", "Portfolio"),
      must("radio", "Are you authorized to work lawfully in the United States for Laminar?", yes),
      must("radio", "Are you able to work in-person at least 3-4 days a week in Somerville, MA or San Francisco, CA?", yes),
      may("text", "Would you like to share who referred you to this opportunity? If so, please include here.", fact),
      must("textarea", "What interests you about this role, and how do your skills or experience make you a good fit?", essay),
      must("radio", "Will you now or in the future require Laminar to commence (\u201csponsor\u201d) an immigration case in order to employ you (for example, H-1B or other employment-based immigration case)? This is sometimes called \u201csponsorship\u201d for an employment-based visa status.", no),
    ],
  },
  {
    site: "lever", company: "Modern Intelligence", read: "2026-12-27",
    questions: [
      ...top(["phone", "location"]), ...links("LinkedIn", "Twitter", "GitHub", "Portfolio"),
      must("radio", "Are you able to obtain a DoD security clearance?", { ...fact, options: ["Yes", "No", "I don't know"] }),
      must("radio", "Are you a United States citizen (legally required for Department of Defense contracting)?", yes),
      ...selfId.slice(0, 2),
      may("select", "Veteran status", {
        eeo: true, options: ["I identify as one or more of the classifications of protected veteran listed above", "I am not a protected veteran", "I decline to self-identify for protected veteran status"], want: ["I am not a protected veteran"],
      }),
      may("select", "Disability status", {
        eeo: true, options: ["Yes, I have a disability, or have had one in the past", "No, I do not have a disability and have not had one in the past", "I do not want to answer"], want: ["No, I do not have a disability and have not had one in the past"],
      }),
    ],
  },
  {
    site: "lever", company: "Aledade", read: "2026-12-27", paraphrased: true,
    questions: [
      ...top(["phone"]), ...links("LinkedIn", "Twitter", "GitHub", "Portfolio", "Other"),
      must("radio", "Are you legally eligible to work in the United States?", yes),
      must("radio", "Do you currently require the company's sponsorship or need the company's assistance to obtain or maintain authorization to work in the United States (for example, H-1B, TN or E-3)?", no),
      must("radio", "In the future, will you require the company's sponsorship or need the company's assistance to obtain or maintain authorization to work in the United States (for example, H-1B, TN or E-3)?", no),
      must("text", "How did you learn about Aledade?", { want: ["LinkedIn"] }),
      must("text", "What is your desired compensation for this position?", { want: ["90000"] }),
      must("radio", "Are you currently employed by an Aledade Partner Practice?", { ...ask, ok: ["No"] }),
      must("select", "Please list the state that you plan to be physically located in while employed with our company?", {
        ...fact, options: [...STATES, "Washington, D.C.", "Puerto Rico", "Outside of United States"], ok: ["North Carolina"], help: "Employees must be located in the U.S., even in remote roles.",
      }),
      must("radio", "Are you subject to an agreement with a former employer or other party (such as a non-competition or non-solicitation agreement) that could limit your work with our company?", { ...fact, options: ["Yes", "No", "Not sure / would like to discuss"] }),
      must("radio", "Would you like to opt-in to receiving text messages for this role regarding the hiring process?", {
        options: ["Yes, I do want to opt-in to receiving text messages as stated above.", "No, I do not want to opt-in to receiving text messages as stated above."], want: ["Yes, I do want to opt-in to receiving text messages as stated above."],
        help: "Choosing No will not remove you from consideration. Message and data rates may apply, and you can reply STOP to opt out.",
      }),
      must("checkbox", 'By clicking "Submit Application" I agree to the Aledade Applicant Privacy Policy & Terms of Service', { want: ["checked"] }),
      must("checkbox", 'By clicking "Submit Application" I certify that all statements made in this application are true and complete.', { want: ["checked"] }),
      ...selfId,
    ],
  },
];
