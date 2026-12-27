/** Country names offered for "citizenship" answers, and the other spellings forms use. Pure lookup. */

export const COUNTRIES: readonly string[] = [
  "Afghanistan", "Albania", "Algeria", "Andorra", "Angola", "Antigua and Barbuda", "Argentina", "Armenia", "Australia", "Austria",
  "Azerbaijan", "Bahamas", "Bahrain", "Bangladesh", "Barbados", "Belarus", "Belgium", "Belize", "Benin", "Bhutan", "Bolivia",
  "Bosnia and Herzegovina", "Botswana", "Brazil", "Brunei", "Bulgaria", "Burkina Faso", "Burundi", "Cabo Verde", "Cambodia",
  "Cameroon", "Canada", "Central African Republic", "Chad", "Chile", "China", "Colombia", "Comoros", "Congo", "Costa Rica",
  "Croatia", "Cuba", "Cyprus", "Czechia", "Democratic Republic of the Congo", "Denmark", "Djibouti", "Dominica",
  "Dominican Republic", "Ecuador", "Egypt", "El Salvador", "Equatorial Guinea", "Eritrea", "Estonia", "Eswatini", "Ethiopia",
  "Fiji", "Finland", "France", "Gabon", "Gambia", "Georgia", "Germany", "Ghana", "Greece", "Grenada", "Guatemala", "Guinea",
  "Guinea-Bissau", "Guyana", "Haiti", "Honduras", "Hong Kong", "Hungary", "Iceland", "India", "Indonesia", "Iran", "Iraq",
  "Ireland", "Israel", "Italy", "Ivory Coast", "Jamaica", "Japan", "Jordan", "Kazakhstan", "Kenya", "Kiribati", "Kosovo",
  "Kuwait", "Kyrgyzstan", "Laos", "Latvia", "Lebanon", "Lesotho", "Liberia", "Libya", "Liechtenstein", "Lithuania",
  "Luxembourg", "Macau", "Madagascar", "Malawi", "Malaysia", "Maldives", "Mali", "Malta", "Marshall Islands", "Mauritania",
  "Mauritius", "Mexico", "Micronesia", "Moldova", "Monaco", "Mongolia", "Montenegro", "Morocco", "Mozambique", "Myanmar",
  "Namibia", "Nauru", "Nepal", "Netherlands", "New Zealand", "Nicaragua", "Niger", "Nigeria", "North Korea", "North Macedonia",
  "Norway", "Oman", "Pakistan", "Palau", "Palestine", "Panama", "Papua New Guinea", "Paraguay", "Peru", "Philippines",
  "Poland", "Portugal", "Qatar", "Romania", "Russia", "Rwanda", "Saint Kitts and Nevis", "Saint Lucia",
  "Saint Vincent and the Grenadines", "Samoa", "San Marino", "Sao Tome and Principe", "Saudi Arabia", "Senegal", "Serbia",
  "Seychelles", "Sierra Leone", "Singapore", "Slovakia", "Slovenia", "Solomon Islands", "Somalia", "South Africa",
  "South Korea", "South Sudan", "Spain", "Sri Lanka", "Sudan", "Suriname", "Sweden", "Switzerland", "Syria", "Taiwan",
  "Tajikistan", "Tanzania", "Thailand", "Timor-Leste", "Togo", "Tonga", "Trinidad and Tobago", "Tunisia", "Turkey",
  "Turkmenistan", "Tuvalu", "Uganda", "Ukraine", "United Arab Emirates", "United Kingdom", "United States", "Uruguay",
  "Uzbekistan", "Vanuatu", "Vatican City", "Venezuela", "Vietnam", "Yemen", "Zambia", "Zimbabwe",
];

const ALIASES: Readonly<Record<string, string>> = {
  usa: "United States",
  us: "United States",
  "u s": "United States",
  "u s a": "United States",
  "united states of america": "United States",
  uk: "United Kingdom",
  "great britain": "United Kingdom",
  "russian federation": "Russia",
  "islamic republic of iran": "Iran",
  "syrian arab republic": "Syria",
  dprk: "North Korea",
  "democratic peoples republic of korea": "North Korea",
  "democratic people s republic of korea": "North Korea",
  "peoples republic of china": "China",
  "people s republic of china": "China",
  burma: "Myanmar",
  "republic of korea": "South Korea",
};

const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

const BY_KEY: ReadonlyMap<string, string> = new Map([...COUNTRIES.map((c) => [norm(c), c] as const), ...Object.entries(ALIASES)]);

/** The listed country for any known spelling, else null. */
export function findCountry(name: string): string | null {
  return BY_KEY.get(norm(name)) ?? null;
}

/** Every other spelling of a listed country, the listed one first. */
export function countrySpellings(country: string): string[] {
  if (country === "United States") return ["United States", "United States of America", "USA", "US", "U.S."];
  return [country, ...Object.entries(ALIASES).filter(([, c]) => c === country).map(([alias]) => alias)];
}

/** Every country a sentence names (longest names first, so "Papua New Guinea" is not also "Guinea"). "us" the word is ignored. */
export function countriesNamed(text: string): string[] {
  let rest = ` ${norm(text)} `;
  const found = new Set<string>();
  for (const [key, country] of [...BY_KEY].sort((a, b) => b[0].length - a[0].length)) {
    if (key === "us" || !rest.includes(` ${key} `)) continue;
    found.add(country);
    rest = rest.split(` ${key} `).join(" | ");
  }
  return [...found];
}
