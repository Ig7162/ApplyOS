import { ask, essay, fact, may, must, no, yes, type PracticeForm, type PracticeQuestion } from "./types";

/** Twelve Ashby postings, every option read on the page. */

const LINKEDIN = { want: ["https://www.linkedin.com/in/zelda-quimby"] } as const;
const GITHUB = { want: ["https://github.com/zelda-quimby"] } as const;
/** A box asking for one link of several kinds: any of the candidate's own fits. */
const ANY_LINK = { want: ["https://github.com/zelda-quimby", "https://zelda-quimby.example.test", "https://www.linkedin.com/in/zelda-quimby"] } as const;
const name = (label = "Name") => must("text", label, { want: ["Zelda Quimby"] });
const email = (label = "Email") => must("email", label, { want: ["zelda@example.test"] });
const phone = (label = "Phone Number") => must("tel", label, { want: ["+1 910-555-0188"] });
const resume = must("file", "Resume", { want: ["resume.pdf"] });
const PLACE = { options: ["Wilmington, North Carolina, United States", "Wilmington, Delaware, United States"], want: ["Wilmington, North Carolina, United States"] } as const;

const RACES = [
  "Hispanic or Latino", "White (Not Hispanic or Latino)", "Black or African American (Not Hispanic or Latino)", "Native Hawaiian or Other Pacific Islander (Not Hispanic or Latino)",
  "Asian (Not Hispanic or Latino)", "American Indian or Alaska Native (Not Hispanic or Latino)", "Two or More Races (Not Hispanic or Latino)", "Decline to self-identify",
];
const survey: PracticeQuestion[] = [
  may("radio", "Gender", { eeo: true, options: ["Male", "Female", "Decline to self-identify"], want: ["Female"] }),
  may("radio", "Race", { eeo: true, options: RACES, want: ["White (Not Hispanic or Latino)"] }),
  may("radio", "Veteran Status", {
    eeo: true, options: ["I identify as one or more of the classifications of protected veteran", "I am not a protected veteran", "I decline to self-identify"], want: ["I am not a protected veteran"],
  }),
];

export const ASHBY_FORMS: readonly PracticeForm[] = [
  {
    site: "ashby", company: "N1", read: "2026-12-27",
    questions: [
      name(), email(), may("text", "LinkedIn URL", LINKEDIN), may("text", "Twitter URL", fact), resume, must("location", "Location", PLACE),
      must("radio", "Are you willing to relocate to NYC (if not in NYC already)?", { options: ["Yes", "No", "N/A"], want: ["Yes"] }),
      may("text", "When is your earliest start date?", { want: ["January 11, 2027"] }),
      must("textarea", "Why N1?", essay),
    ],
  },
  {
    site: "ashby", company: "Benchling", read: "2026-12-27",
    questions: [
      name(), email(), resume, phone(), must("location", "Location", PLACE),
      may("checkboxes", "Pronouns", { options: ["She/Her/Hers", "He/Him/His", "They/Them/Theirs", "Prefer not to answer"], want: ["They/Them/Theirs"] }),
      may("text", "Linkedin Profile", LINKEDIN),
      must("radio", "Expected Graduation Date", {
        help: "If you are graduating before Fall 2027, please apply for a full-time role instead of an internship!",
        options: ["Prior to Winter 2026", "Winter 2026 (December 2026)", "Summer 2027 (May/June 2027)", "Winter 2027 (December 2027)", "Summer 2028 (May/June 2028)"], want: ["Winter 2026 (December 2026)"],
      }),
      must("radio", "Please acknowledge this is an in office position based in San Fransisco, CA. Interns are expected to be on-site 5 days per week.", { options: ["I acknowledge"], want: ["I acknowledge"] }),
      must("radio", "Internship Term", { ...fact, options: ["Summer 2027"], ok: ["Summer 2027"] }),
      must("radio", "I acknowledge by submitting an application for this role that I accept and agree to Benchling's global applicant privacy policy, which may be accessed on the link below:", { options: ["I acknowledge"], want: ["I acknowledge"] }),
      must("radio", "U.S. Work Authorization Status", { options: ["Can work for any employer", "Can work for current employer", "Seeking work authorization"], want: ["Can work for any employer"] }),
      may("yesno", "Will you now, or sometime in the future, require visa sponsorship?", no),
      must("textarea", "What AI tools are you currently using today and how are you using them?", essay),
      ...survey,
    ],
  },
  {
    site: "ashby", company: "Notion", read: "2026-12-27",
    questions: [
      name("Full Name"), email(), phone("Phone"), resume, must("text", "LinkedIn Profile", LINKEDIN), must("location", "Current Location", PLACE),
      must("radio", "What pronouns would you like our team to use when addressing you?", { options: ["He/Him", "She/Her", "They/Them", "Prefer not to say", "Not represented here"], want: ["They/Them"] }),
      must("checkboxes", "Which office would you like to be considered for?", { options: ["San Francisco, CA", "New York City, NY"], want: ["San Francisco, CA", "New York City, NY"] }),
      must("yesno", "Our anchor days are Mondays, Tuesdays and Thursdays. Can you commit to working from the office on those days?", yes),
      must("yesno", "Are you authorized to work lawfully in the United States?", yes),
      must("radio", "For this specific internship, will you require any of the below sponsorship for employment?", { options: ["J1", "F1", "None", "Other"], want: ["None"] }),
      must("radio", "Will you now or at any time in the future require sponsorship for employment visa status (e.g. H1B, OPT)?", { options: ["OPT", "H1B", "TN", "None", "Other"], want: ["None"] }),
      may("checkboxes", "How did you hear about this opportunity? (select all that apply)", { options: ["LinkedIn", "Glassdoor", "Notion Blog", "Notion Employee", "Notion Website", "Billboard/Outdoor Ads", "Conference or Meetup"], want: ["LinkedIn"] }),
      must("radio", "How many prior industry internships have you had?", { ...fact, options: ["0", "1", "2", "3+"], ok: ["1"] }),
      must("yesno", "Do you have industry experience with LLMs?", ask),
      must("yesno", "Have you built a personal project using LLM's?", ask),
      must("textarea", "Please describe your AI experience.", essay),
      must("textarea", "What are some AI specific technologies you are comfortable with?", essay),
      must("textarea", "Why do you want to work at Notion?", essay),
      must("text", "Github Link", GITHUB),
      may("text", "School", { want: ["University of North Carolina Wilmington"] }),
      must("date", "Graduation Date", fact),
      must("checkboxes", "Degree Type", { options: ["Undergraduate/Bachelors", "Master's", "PhD", "MBA"], want: ["Undergraduate/Bachelors"] }),
      ...survey,
    ],
  },
  {
    site: "ashby", company: "Nooks", read: "2026-12-27",
    questions: [
      resume, may("text", "LinkedIn Profile URL", LINKEDIN), name("Full Name"), email("Email Address"), phone(),
      must("yesno", "It's ok to text me updates on my application.", yes), must("location", "Location", PLACE),
      must("radio", "Are you able to come in to the San Francisco office 3 days per week (Monday, Tuesday, Thursday)?", {
        options: ["Yes, I live locally", "Yes, but I will need to relocate", "No. I do not live locally nor do I plan to relocate"], want: ["Yes, but I will need to relocate"],
      }),
      must("radio", "What gender do you identify with?", { eeo: true, options: ["Female", "Male", "Decline to self identify"], want: ["Female"] }),
      must("radio", "Are you Hispanic/Latino?", { eeo: true, options: ["Yes", "No", "Decline to self identify"], want: ["No"] }),
      must("radio", "Are you a protected Veteran?", { eeo: true, options: ["Yes", "No", "Decline to self identify"], want: ["No"] }),
      must("radio", "Disability Status", {
        eeo: true, options: ["I have a disability, or have had one in the past", "I do not have a disability and have not had one in the past", "I do not want to answer"], want: ["I do not have a disability and have not had one in the past"],
      }),
      must("radio", "Are you legally authorized to work in the United States? (Yes/No)", yes),
      must("radio", "Will you now or in the future require sponsorship for employment visa status (e.g., H-1B, TN, etc.)?", no),
      may("text", "If yes, please let us know what kind and the expiration date.", fact),
    ],
  },
  {
    site: "ashby", company: "Netic", read: "2026-12-27",
    questions: [
      name(), email(), must("text", "LinkedIn", LINKEDIN), resume, phone(), may("location", "Location", PLACE),
      must("date", "When can you start a new role?", { want: ["01/11/2027"] }),
      must("yesno", "Are you able to work from our SF office five days per week?", yes),
      may("textarea", "Additional Information", essay),
      must("yesno", "Will you now or in the future require sponsorship for employment visa status in the United States?", no),
      must("text", "What school do you attend (or most recently attended)?", { want: ["University of North Carolina Wilmington"] }),
      must("text", "What degree and major are you pursuing (or did you complete)?", {
        want: ["BS in Computer Science", "BS, Computer Science", "Bachelor of Science in Computer Science", "Bachelor's degree in Computer Science", "Bachelor's degree in Computer Science, expected December 2026"],
      }),
      must("text", "When do you graduate (or when did you graduate)? Month and year", { want: ["December 2026"] }),
      must("textarea", "What's the most impressive thing you've built?", essay),
      may("text", "GitHub, portfolio, or link to a project you're proud of", ANY_LINK),
    ],
  },
  {
    site: "ashby", company: "Parallel", read: "2026-12-27",
    questions: [
      name("First and Last Name"), email(), resume,
      must("text", "A link we should look at (github/portfolio/papers/linkedin/twitter/other)", ANY_LINK),
      must("text", "Excited to work in-person?", { want: ["Yes"] }),
      must("text", "Why Parallel?", { ...essay, help: "No more than 2 sentences" }),
      must("text", "Why you?", { ...essay, help: "What have you built that you are most proud of?" }),
      must("checkboxes", "How did you hear about Parallel?", {
        options: ["Word of mouth", "LinkedIn", "X / Twitter", "Google Search", "ChatGPT / Claude / AI", "Following Parag", "Events / Conferences", "Podcast", "Billboards / Outdoor ads", "Other"], want: ["LinkedIn"],
      }),
      must("yesno", "Are you legally authorized to work in the United States?", yes),
      must("yesno", "Will you now or in the future require employer sponsorship to work in the United States?", no),
      may("text", "Were you referred by someone currently working at Parallel? If so, please share their name.", { ...fact, ok: ["No"] }),
      ...survey,
    ],
  },
  {
    site: "ashby", company: "Ambrook", read: "2026-12-27",
    questions: [
      name(), email(), resume, must("text", "LinkedIn", LINKEDIN), must("location", "Location", PLACE),
      must("yesno", "Are you authorized to work in the United States for any employer?", yes),
      must("yesno", "Will you now or in the future require visa sponsorship?", no),
      must("text", "How did you hear about Ambrook?", { want: ["LinkedIn"] }),
      must("textarea", "What excites you about Ambrook?", essay),
      must("textarea", "If you had one month with no obligations, what would you do?", essay),
      must("textarea", "Describe a time you kept pushing when others would have stopped.", essay),
      may("text", "GitHub, Personal Website, or Portfolio", ANY_LINK),
    ],
  },
  {
    site: "ashby", company: "Render", read: "2026-12-27",
    questions: [
      name(), may("text", "Pronouns", { want: ["they/them"] }), email(), phone("Phone"), must("location", "Location", PLACE),
      may("text", "Website", { want: ["https://zelda-quimby.example.test"] }), may("text", "LinkedIn", LINKEDIN), resume, may("file", "Cover Letter", fact),
      must("yesno", "Are you legally authorized to work in the United States of America?", yes),
      must("yesno", "Will you now or in the future require visa sponsorship for employment in the United States of America?", no),
      must("combobox", "How did you hear about Render?", { options: ["Friend or colleague", "Google search", "Hacker News", "LinkedIn", "Podcast", "Other"], want: ["LinkedIn"], assumed: true }),
      ...survey,
    ],
  },
  {
    site: "ashby", company: "Scout AI", read: "2026-12-27",
    questions: [
      name(), email(), resume, must("url", "Linkedin", LINKEDIN),
      must("yesno", "This position requires access to export-controlled technical data. Are you a U.S. person, meaning a U.S. citizen, U.S. national, lawful permanent resident, refugee under 8 U.S.C. \u00a7 1157, or asylee under 8 U.S.C. \u00a7 1158?", yes),
    ],
  },
  {
    site: "ashby", company: "Fellow", read: "2026-12-27", abroad: true,
    questions: [
      name(), email(), resume, must("text", "Linkedin", LINKEDIN),
      must("text", "What is your expected yearly salary?", { ...fact, ok: ["90000"] }),
      must("text", "Do you have experience in a high-growth startup? If yes, please share a few short details.", essay),
      must("yesno", "Do you live in Ottawa?", no),
      must("text", "Do you require VISA support?", fact),
      may("text", "(If Applicable) Who referred you for this position?", fact),
    ],
  },
  {
    site: "ashby", company: "Koah", read: "2026-12-27",
    questions: [
      name(), email(), resume, may("url", "Linkedin", LINKEDIN),
      must("textarea", "What makes you excited about Koah?", essay),
      must("radio", "Are you authorized to work lawfully in the US, without employer support?", yes),
      must("checkboxes", "How did you hear about Koah?", {
        options: ["LinkedIn", "Indeed", "News article or press coverage", "Socially - friends, family, or Koah employee", "AI chat bot", "Search engine", "Social media", "Other"], want: ["LinkedIn"],
      }),
    ],
  },
  {
    site: "ashby", company: "Factory", read: "2026-12-27",
    questions: [
      name("Full Name"), email(), phone(), must("location", "Location", PLACE), must("text", "Current Company", { want: ["Harbor Labs"] }), must("text", "LinkedIn URL", LINKEDIN), resume, may("file", "Cover Letter", fact),
      must("yesno", "Will you now or in the future require employer sponsorship to work in the country where this position is located?", no),
      may("textarea", "Why are you interested in working at Factory?", essay),
    ],
  },
];
