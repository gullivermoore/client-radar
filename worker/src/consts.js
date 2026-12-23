// The rules that sat at the top of Code.gs 2.4.0, kept the same on purpose.
export const SERVER_VERSION = '3.1.0';
export const MIN_CLIENT_VERSION = '3.0.0';   // the 2.x page (talking to the Sheet) never reaches here, but an old cached 3.x might

export const CONTACTS = 'Contacts';
export const ARCHIVE = 'Archive';
export const DATE_COLS = ['Last contacted', 'Last email', 'Last LinkedIn', 'Added'];
export const OWN_DOMAINS = ['sundaytreat.com'];
export const MEETING_DAYS = 14;
export const MAX_GUESTS_PER_EVENT = 15;
export const FREE_MAIL = ['gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.co.uk', 'outlook.com', 'live.com', 'yahoo.com', 'yahoo.co.uk', 'icloud.com', 'me.com', 'aol.com', 'btinternet.com', 'proton.me', 'protonmail.com'];
export const LONG_SESSION_DAYS = 30;
export const SHORT_SESSION_DAYS = 1;
export const CALENDAR_FRESH_MS = 10 * 60e3;   // calendars are read from Google at most every 10 minutes unless someone asks

export const CONTACT_COLS = ['Name', 'Company', 'Job Title', 'Type', 'Tier', 'Prospect status', 'Lead source', 'Owner', 'Client code',
  'Last contacted', 'Reconnect', 'Status', 'Note', 'LinkedIn', 'Email', 'Last email', 'Last email from', 'Last LinkedIn',
  'Testimonial', 'Chases', 'Job history', 'Old group', 'Met by', 'Added', 'Updated', 'Updated by', 'ID'];
export const MARKS_ALLOWED = ['project', 'lead', 'notlead'];
export const LINKEDIN_MARKS = ['sent', 'connected', 'skip'];
export const PROJECT_WORDS = /\b(brief|briefs|briefing|pitch|proposal|rfp|tender|kick ?off|scoping|new project|quote|estimate|concept)\b/i;
export const LP_WORDS = /leads\s*(&|and)\s*proposals/i;

export const TYPES = ['Prospect', 'Client'];
export const PROSPECT_STATUS = ['Meeting booked', 'Hot', 'Warm', 'Cold'];
export const TIERS = ['A', 'B', 'C'];
export const LEAD_SOURCES = ['Repeat client', 'SoPro', 'SEO', 'Organic referral', 'Requested referral', 'Client move', 'Networking', 'Partnerships', 'New business agency', 'Apollo.io', 'Procurement'];
export const RECONNECT = ['Leave For Now', 'Reconnected', 'Positive Reply'];
export const STATUS = ['Chasing', 'Responding', 'Ghosted'];
export const TESTI = ['To ask', 'Asked', 'Received', 'Not suitable'];

export const EDITABLE = ['Name', 'Company', 'Job Title', 'Type', 'Tier', 'Prospect status', 'Lead source', 'Owner', 'Client code',
  'Last contacted', 'Reconnect', 'Status', 'Note', 'LinkedIn', 'Email', 'Testimonial'];
export const BULK_FIELDS = ['Type', 'Tier', 'Prospect status', 'Owner', 'Lead source'];

export const GENERIC_ERROR = 'Something went wrong on our side. Please try again, and tell Gully or Oli if it keeps happening.';
