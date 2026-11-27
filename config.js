/* Arunesh Money Manager: configuration. Contains NO secrets.
   The Google Client ID is a public identifier, not a password. You can paste it in
   Settings inside the app, so you never need to edit this file. */
self.APP_CONFIG = {
  appName: "Arunesh Money Manager",
  version: "1.0.0",
  googleClientId: "", // optional: paste here, or in the app's Settings screen
  expenseTabs: [
    { id: "personal",    name: "Personal",               short: "Personal",     icon: "🏠", color: "#ec4899", voiceKeys: ["personal"] },
    { id: "cognotic",    name: "Cognotic AI Consulting", short: "Cognotic AI",  icon: "🧠", color: "#6366f1", voiceKeys: ["cognotic ai consulting", "cognitive ai consulting", "cognotic", "cognitive", "cognitic", "cognetic", "consulting"] },
    { id: "storysharks", name: "Story Sharks INC",       short: "Story Sharks", icon: "🦈", color: "#06b6d4", voiceKeys: ["story sharks inc", "story sharks", "storysharks", "story shark", "storyshark"] },
    { id: "pahari",      name: "Pahari Ajayabghar",      short: "Pahari",       icon: "🏔️", color: "#f59e0b", voiceKeys: ["pahari ajayabghar", "pahari", "ajayabghar", "ajayab ghar", "ajaib ghar", "ajab ghar"] },
  ],
  // Income source buttons are added by you in Settings → Income sources.
  incomeColors: ["#10b981", "#8b5cf6", "#f97316", "#14b8a6", "#e11d48", "#3b82f6", "#84cc16", "#a855f7"],
  maxReceiptMB: 10,
  receiptTypes: { "application/pdf": "PDF", "image/jpeg": "JPG", "image/png": "PNG", "image/webp": "WEBP" },
  speechLang: "en-IN",
  // Names in your OLD Google Sheet "Division" column → tab id (used by Import)
  legacyDivisionMap: { "personal": "personal", "cognoticai consulting": "cognotic", "cognotic ai consulting": "cognotic", "pahari ajayabghar": "pahari", "story sharks inc": "storysharks", "storysharks inc": "storysharks" },
};
