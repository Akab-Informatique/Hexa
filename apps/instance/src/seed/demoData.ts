// Fictional catalogue for the "demo" seed profile: an invented firm and invented clients. Nothing here is real:
// emails use the reserved ".test" domain, phones use 555-01xx, and tax / business numbers start with 999 / 000.

export const FIRM = {
  name: "Groupe Comptable Boréal inc.",
  city: "Trois-Rivières",
  address: "100, rue des Forges, bureau 400\nTrois-Rivières QC  G9A 0A0",
  phone: "819 555-0100",
  email: "info@comptableboreal.test",
  website: "https://comptableboreal.test",
  gstNumber: "000000000 RT0001",
  qstNumber: "0000000000 TQ0001",
  paymentInstructions: "Paiement par virement Interac à paiements@comptableboreal.test ou par chèque à l'ordre de Groupe Comptable Boréal inc.",
  invoiceFooter: "Merci de votre confiance. Données fictives de démonstration.",
};

export const DEMO_PASSWORD = "DemoBoreal2026!";

export interface DemoStaff { key: string; email: string; name: string; title: string; phone: string; hired: string; wage: number; group: "administrators" | "staff" }
export const STAFF: DemoStaff[] = [
  { key: "pres", email: "admin@demo.test", name: "Hélène Boisvert", title: "Présidente et CPA associée", phone: "819 555-0101", hired: "2009-03-02", wage: 95, group: "administrators" },
  { key: "mat", email: "mathieu.vachon@comptableboreal.test", name: "Mathieu Vachon", title: "Technicien senior en fiscalité", phone: "819 555-0102", hired: "2015-08-17", wage: 52, group: "staff" },
  { key: "sab", email: "sabrina.gauthier@comptableboreal.test", name: "Sabrina Gauthier", title: "Technicienne comptable", phone: "819 555-0103", hired: "2019-01-14", wage: 42, group: "staff" },
  { key: "jul", email: "employe@demo.test", name: "Julien Lacasse", title: "Technicien comptable", phone: "819 555-0104", hired: "2022-05-30", wage: 36, group: "staff" },
  { key: "kar", email: "karine.desilets@comptableboreal.test", name: "Karine Désilets", title: "Adjointe administrative", phone: "819 555-0105", hired: "2018-10-01", wage: 31, group: "staff" },
];

export const FIRST = ["Alexandre", "Anne", "Benoît", "Caroline", "Daniel", "Émilie", "François", "Geneviève", "Hugo", "Isabelle", "Jérôme", "Karine", "Louis", "Mélanie", "Nicolas", "Océane", "Patrick", "Rachel", "Samuel", "Tania", "Vincent", "Yannick", "Claudine", "Martin", "Sophie"];
export const LAST = ["Beaudoin", "Carignan", "Désaulniers", "Ethier", "Francoeur", "Grenier", "Héroux", "Lafrenière", "Massicotte", "Nadeau", "Ouimet", "Pellerin", "Quintal", "Rochette", "Saucier", "Thibodeau", "Vadnais", "Archambault", "Bellemare", "Cormier", "Dufour", "Genest", "Landry", "Morissette", "Plourde"];

/**
 * Flags: B bookkeeping (monthly), P payroll, T GST/QST (m monthly, q quarterly), F financial statements, X corporate tax return (T2 / CO-17),
 * R T4 / RL-1. Contract: m = monthly flat fee, y = yearly package, h = hourly contract, "" = none.
 */
export interface DemoCompany {
  name: string; city: string; fye: string; title: string; flags: string; tps: "" | "m" | "q"; contract: "" | "m" | "y" | "h";
  amount?: number; rate?: number; terms?: number; adminFee?: boolean; cls?: "gold" | "silver" | "bronze"; nonprofit?: boolean; software?: string; portal?: boolean; sector: string;
}
export const COMPANIES: DemoCompany[] = [
  { name: "Construction Lemay & Fils inc.", city: "Trois-Rivières", fye: "12-31", title: "Président", flags: "BPTFXR", tps: "m", contract: "m", amount: 1450, cls: "gold", software: "Sage 50", portal: true, sector: "Construction" },
  { name: "Restaurant Chez Bastien inc.", city: "Trois-Rivières", fye: "12-31", title: "Propriétaire", flags: "BPTFX", tps: "m", contract: "m", amount: 780, cls: "silver", software: "QuickBooks en ligne", sector: "Restauration" },
  { name: "Clinique dentaire Dre Marcotte inc.", city: "Shawinigan", fye: "06-30", title: "Dentiste propriétaire", flags: "BTFXR", tps: "q", contract: "y", amount: 5200, cls: "gold", sector: "Santé" },
  { name: "Transport Gervais & frères ltée", city: "Louiseville", fye: "09-30", title: "Vice-président", flags: "BPTFXR", tps: "m", contract: "m", amount: 1100, cls: "silver", software: "Acomba", sector: "Transport" },
  { name: "Les Entreprises Pronovost 2020 inc.", city: "Bécancour", fye: "12-31", title: "Président", flags: "BTFX", tps: "q", contract: "h", rate: 115, cls: "silver", sector: "Excavation" },
  { name: "Boulangerie Au Fournil doré inc.", city: "Nicolet", fye: "03-31", title: "Propriétaire", flags: "BPTF", tps: "q", contract: "m", amount: 520, cls: "bronze", sector: "Alimentation" },
  { name: "Fondation Les Mains tendues", city: "Trois-Rivières", fye: "03-31", title: "Directrice générale", flags: "BF", tps: "", contract: "y", amount: 3400, adminFee: false, nonprofit: true, cls: "bronze", sector: "OBNL" },
  { name: "Plomberie Chamberland inc.", city: "Shawinigan", fye: "12-31", title: "Propriétaire", flags: "BTFX", tps: "q", contract: "m", amount: 460, cls: "bronze", sector: "Métiers" },
  { name: "Électro-Mécanique Desrosiers inc.", city: "Drummondville", fye: "08-31", title: "Président", flags: "BPTFXR", tps: "m", contract: "m", amount: 1280, cls: "gold", sector: "Industriel" },
  { name: "Garage Léveillé & fils inc.", city: "Trois-Rivières-Ouest", fye: "12-31", title: "Propriétaire", flags: "BTFX", tps: "q", contract: "m", amount: 540, cls: "bronze", sector: "Automobile" },
  { name: "Pharmacie Beaulieu-Ouellet inc.", city: "Trois-Rivières", fye: "12-31", title: "Pharmacienne propriétaire", flags: "BPTFXR", tps: "m", contract: "m", amount: 1650, cls: "gold", sector: "Santé" },
  { name: "Ferme avicole Sansregret s.e.n.c.", city: "Saint-Léonard-d'Aston", fye: "12-31", title: "Associé", flags: "BTF", tps: "q", contract: "y", amount: 2800, cls: "silver", sector: "Agriculture" },
  { name: "Physio Mouvement Plus inc.", city: "Shawinigan", fye: "12-31", title: "Physiothérapeute", flags: "BTFX", tps: "q", contract: "h", rate: 110, cls: "silver", sector: "Santé" },
  { name: "Boutique Lumière d'automne inc.", city: "Trois-Rivières", fye: "01-31", title: "Propriétaire", flags: "BTF", tps: "q", contract: "m", amount: 390, adminFee: false, cls: "bronze", sector: "Commerce de détail" },
  { name: "Immeubles Saint-Maurice inc.", city: "Trois-Rivières", fye: "12-31", title: "Président", flags: "BTFX", tps: "q", contract: "m", amount: 640, cls: "silver", sector: "Immobilier" },
  { name: "Studio Graphik Nord inc.", city: "Trois-Rivières", fye: "06-30", title: "Directeur créatif", flags: "BTFX", tps: "q", contract: "m", amount: 430, cls: "bronze", sector: "Services créatifs" },
  { name: "Association des commerçants du Vieux-Port", city: "Trois-Rivières", fye: "12-31", title: "Trésorier", flags: "BF", tps: "", contract: "y", amount: 1900, adminFee: false, nonprofit: true, cls: "bronze", sector: "OBNL" },
  { name: "Déneigement Boisclair inc.", city: "Bécancour", fye: "04-30", title: "Propriétaire", flags: "BPTFX", tps: "m", contract: "m", amount: 690, cls: "bronze", sector: "Services" },
  { name: "Fournier-Dumas architectes s.e.n.c.", city: "Trois-Rivières", fye: "12-31", title: "Architecte associée", flags: "BPTFXR", tps: "m", contract: "m", amount: 1320, cls: "gold", sector: "Services professionnels" },
  { name: "Brasserie artisanale La Mauricienne inc.", city: "Shawinigan", fye: "12-31", title: "Cofondateur", flags: "BPTFX", tps: "m", contract: "m", amount: 980, cls: "silver", sector: "Alimentation" },
  { name: "CPE Les Petits Cailloux", city: "Nicolet", fye: "03-31", title: "Directrice", flags: "BPF", tps: "", contract: "y", amount: 3900, adminFee: false, nonprofit: true, cls: "silver", sector: "OBNL" },
  { name: "Toitures Lavigne inc.", city: "Louiseville", fye: "10-31", title: "Président", flags: "BTFX", tps: "q", contract: "", cls: "bronze", sector: "Construction" },
  { name: "Ébénisterie Rhéaume inc.", city: "Drummondville", fye: "12-31", title: "Propriétaire", flags: "BTFX", tps: "q", contract: "", cls: "bronze", sector: "Fabrication" },
  { name: "Agence de voyages Horizon Boréal inc.", city: "Trois-Rivières", fye: "12-31", title: "Directrice", flags: "BTFX", tps: "q", contract: "h", rate: 105, cls: "silver", sector: "Tourisme" },
  { name: "Consultants TI Cybernord inc.", city: "Trois-Rivières", fye: "12-31", title: "Président", flags: "BTFXR", tps: "q", contract: "m", amount: 720, cls: "silver", sector: "Technologies" },
];

export interface DemoPerson { first: string; last: string; city: string; job: string; couple?: string; selfEmployed?: boolean; student?: boolean }
// Individuals. `couple` groups spouses; the "Dubois" family has two parents and two children.
export const PEOPLE: DemoPerson[] = [
  { first: "Gilles", last: "Paquette", city: "Trois-Rivières", job: "Retraité", couple: "paquette" },
  { first: "Denise", last: "Lamothe-Paquette", city: "Trois-Rivières", job: "Retraitée", couple: "paquette" },
  { first: "Simon", last: "Bergeron", city: "Shawinigan", job: "Plombier à son compte", couple: "bergeron", selfEmployed: true },
  { first: "Catherine", last: "Ouellette", city: "Shawinigan", job: "Enseignante", couple: "bergeron" },
  { first: "Raymond", last: "Fortier", city: "Nicolet", job: "Agriculteur", couple: "fortier", selfEmployed: true },
  { first: "Lucie", last: "Gagné-Fortier", city: "Nicolet", job: "Infirmière", couple: "fortier" },
  { first: "Étienne", last: "Boucher", city: "Trois-Rivières", job: "Graphiste", couple: "boucher", selfEmployed: true },
  { first: "Marie-Pier", last: "Turcotte", city: "Trois-Rivières", job: "Ingénieure", couple: "boucher" },
  { first: "Stéphane", last: "Dubois", city: "Bécancour", job: "Électricien", couple: "dubois" },
  { first: "Julie", last: "Rousseau", city: "Bécancour", job: "Technicienne en radiologie", couple: "dubois" },
  { first: "Alice", last: "Dubois", city: "Bécancour", job: "Étudiante", student: true },
  { first: "Nathan", last: "Dubois", city: "Bécancour", job: "Étudiant et travailleur autonome", student: true, selfEmployed: true },
  { first: "Yvon", last: "Charest", city: "Louiseville", job: "Retraité" },
  { first: "Sylvie", last: "Hamelin", city: "Trois-Rivières", job: "Courtière immobilière", selfEmployed: true },
  { first: "Olivier", last: "Marchand", city: "Drummondville", job: "Soudeur" },
];

export const MONTHS_FR = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

export const SERVICES = [
  { name: "Tenue de livres mensuelle", kind: "monthly", cents: 45000, taxable: true },
  { name: "Tenue de livres, paie et taxes", kind: "monthly", cents: 98000, taxable: true },
  { name: "Mission de compilation annuelle", kind: "yearly", cents: 520000, taxable: true },
  { name: "Déclarations de revenus T1 / TP-1 (forfait)", kind: "yearly", cents: 32500, taxable: true },
  { name: "Déclaration T2 / CO-17", kind: "yearly", cents: 185000, taxable: true },
  { name: "Conseil et planification fiscale", kind: "one_time", cents: 15000, taxable: true },
] as const;

// Each vendor has a fixed category, an expense account, plausible labels and a plausible subtotal range (cents).
export const BILL_VENDOR_PROFILES = [
  { name: "Matériaux Beauchemin inc.", category: "Matériaux", account: "5010", min: 120000, max: 880000, subjects: ["Matériaux de charpente", "Isolation et pare-vapeur", "Bois d'oeuvre et contreplaqué", "Gypse et accessoires"] },
  { name: "Location d'équipement Rive-Nord", category: "Location", account: "5030", min: 35000, max: 260000, subjects: ["Location de nacelle (3 jours)", "Location de mini-pelle (semaine)", "Location d'échafaudage", "Location de compacteur"] },
  { name: "Béton Laurentien ltée", category: "Béton", account: "5010", min: 180000, max: 780000, subjects: ["Béton pour dalle", "Béton pour fondations", "Pompe à béton et livraison", "Béton de remplissage"] },
  { name: "Quincaillerie du Moulin", category: "Quincaillerie", account: "5010", min: 8000, max: 95000, subjects: ["Quincaillerie et fixations", "Outillage et consommables", "Vis, clous et ancrages", "Équipement de sécurité"] },
  { name: "Carburants Boréal (station 12)", category: "Carburant", account: "6010", min: 18000, max: 62000, subjects: ["Carburant du mois", "Diesel pour flotte de chantier", "Essence véhicules de service", "Diesel hors route"] },
  { name: "Assurances Chaîne de Confiance", category: "Assurances", account: "6020", min: 90000, max: 480000, subjects: ["Prime d'assurance chantier", "Prime d'assurance responsabilité", "Assurance flotte de véhicules", "Renouvellement cautionnement"] },
  { name: "Électricité Dionne et fils", category: "Électricité", account: "5020", min: 60000, max: 420000, subjects: ["Électricité temporaire", "Raccordement électrique du chantier", "Installation du panneau principal", "Câblage et luminaires"] },
  { name: "Bureau en gros Mauricie", category: "Bureau", account: "6030", min: 6000, max: 48000, subjects: ["Fournitures de bureau", "Papier et cartouches d'encre", "Mobilier de bureau", "Fournitures de roulotte de chantier"] },
  { name: "Sous-traitance Excavation Lacroix", category: "Sous-traitance", account: "5020", min: 250000, max: 880000, subjects: ["Excavation du terrain", "Excavation et remblayage", "Transport de terre et disposition", "Drainage et fondations"] },
  { name: "Toiture et Isolation Nadeau", category: "Toiture", account: "5020", min: 150000, max: 740000, subjects: ["Pose de toiture (membrane)", "Isolation de toiture", "Réparation de solins et gouttières", "Bardeaux d'asphalte"] },
] as const;
export const BILL_VENDORS = BILL_VENDOR_PROFILES.map((v) => v.name);
export const BILL_CENTRES = [
  ["CH-2601", "Résidence Marcotte (chantier)"], ["CH-2602", "Entrepôt Rive-Sud (chantier)"], ["CH-2603", "Agrandissement du garage municipal"], ["ADM", "Administration générale"],
] as const;
export const BILL_ACCOUNTS = [
  ["5010", "Matériaux de construction"], ["5020", "Sous-traitants"], ["5030", "Location d'équipement"], ["5040", "Main-d'œuvre d'agence"],
  ["6010", "Carburant et déplacements"], ["6020", "Assurances"], ["6030", "Fournitures de bureau"], ["6040", "Services publics"],
] as const;
