# Instance de démonstration (Groupe Comptable Boréal)

Environnement à montrer à des prospects : un cabinet comptable **inventé**, rempli de données **entièrement fictives** (aucun nom, courriel,
numéro, adresse, logo ou document réel). Courriels en `.test`, téléphones `819 555-01xx`, numéros d'entreprise et de taxes en `999…` / `000…`.

## Lancer en local

```
npm run demo          # démarre la pile démo (première fois : semis d'environ une minute)
npm run demo:reset    # efface .data-demo/ puis relance : retour aux données d'origine
```

La pile démo vit à côté de `npm run dev` (autres ports, autre dossier de données `.data-demo/`, ignoré par git). Lanceur : `scripts/demo.mjs`.
Config de prévisualisation : `hexa-demo` dans `.claude/launch.json`.

| Service | Port par défaut |
|---|---|
| Application web (Vite) | 5180 |
| API (instance) | 3100 |
| Console | 8090 (admin / admin) |
| Services simulés (courriel, Microsoft, QuickBooks) | 9199 |
| Bases embarquées (PGlite) | 5435 (console), 5436 (instance) |

Si un port est pris, le lanceur prend le suivant libre : les ports réels sont affichés dans le journal au démarrage.

## Comptes

Mot de passe démo, **le même pour les trois** : `DemoBoreal2026!`

| Compte | Rôle |
|---|---|
| `admin@demo.test` | Présidente (Hélène Boisvert), tous les droits, approuve les feuilles de temps et le travail à facturer |
| `employe@demo.test` | Employé (Julien Lacasse), groupe « Personnel » : droits limités (pas d'approbation ni d'administration) |
| `client@demo.test` | Client du portail (Construction Lemay & Fils inc.), accès à « Saisie et Approbation » (factures fournisseurs) |

Aucun changement de mot de passe forcé à la première connexion. Aucun deuxième facteur (2FA) n'est demandé en `DEMO_MODE=1`, y compris pour
le client approbateur (qui l'exige normalement). Les autres employés (`@comptableboreal.test`) ont le même mot de passe mais ne sont pas annoncés.

## Ce que contiennent les données

Dates **relatives à aujourd'hui** (environ 10 mois d'historique, toujours à jour au moment du semis), générées par un PRNG à graine fixe :

- 5 employés (présidente, 3 techniciens, 1 adjointe) avec salaires au dossier RH; taux de facturation : défaut du cabinet 125 $/h, taux de client ou de contrat selon le cas.
- 25 clients corporatifs (construction, restauration, santé, transport, OBNL…) et 15 particuliers, dont 5 couples, une famille (parents et deux enfants) et des liens propriétaire/entreprise (personnes liées).
- Environ 600 tâches : tenue de livres, paie, TPS/TVQ, états financiers, T4/RL-1, et tâches de type **Impôt** (T1/TP-1, T2/CO-17), à tous les statuts, avec échéances, assignations multiples, listes de contrôle et notes (internes et adressées au client). Quelques tâches se créent aussi seules (suivi fiscal automatique).
- Environ 2 000 entrées de temps, réparties par employé et par jour : semaines approuvées/payées, une semaine soumise en attente du président, une rejetée, la semaine courante en saisie; le temps facturable devient « travail à facturer » (en attente, approuvé, exclu ou facturé).
- 27 contrats (forfaits mensuels, forfaits annuels, taux horaire) et leurs charges.
- Environ 340 factures (payées, envoyées, en retard, brouillons), frais d'administration de 5 % là où il s'applique (désactivé pour les OBNL et quelques clients), TPS 5 % / TVQ 9,975 %, numéros `F-00001…`.
- 6 notes de crédit (émises et appliquées, une sans facture, un brouillon, une annulée), numéros `NC-00001…`.
- Portail « Saisie et Approbation » : 19 factures fournisseurs du client Lemay à divers états (brouillon, à approuver, approuvée, retournée, refusée, à corriger, en traitement, classée), avec PDF fictifs, répartition par chantier/poste et journal à chaîne de hachage valide.
- Tableaux de bord (dont temps par client), babillard, base de connaissances et procédures.

Nom du cabinet : **Groupe Comptable Boréal inc.**, Trois-Rivières (couleurs vert-bleu et ambre, logo généré dans `scripts/demo-assets/`).

## Ce qui est simulé ou désactivé (`DEMO_MODE=1`)

- Aucun courriel réel n'est envoyé, aucun appel réel à QuickBooks, Microsoft ou SharePoint : en local, les adresses des services pointent vers `scripts/mock-services.mjs`.
- Le bandeau « démonstration » et le blocage des intégrations viennent du mode démo de l'instance (variable `DEMO_MODE`, voir `apps/instance/src/config.ts`).
- Pas de 2FA obligatoire (voir plus haut).
- Les intégrations (Microsoft 365, QuickBooks, SharePoint) ne sont pas configurées dans les données semées.

## Remettre à zéro une instance Docker de démo

Le semis ne s'exécute qu'**une fois, sur une base vide** (aucun utilisateur). Dans le `.env` de l'instance :

```
SEED_PROFILE=demo
DEMO_MODE=1
INITIAL_ADMIN_EMAIL=admin@demo.test
INITIAL_ADMIN_PASSWORD=<12 caractères ou plus, remplacé par le mot de passe démo au semis>
```

Remise à zéro : arrêter la pile, **supprimer le volume de la base de l'instance**, relancer.

```
docker compose down
docker volume rm <projet>_pgdata        # nom exact : docker volume ls
docker compose up -d                    # la base vide est semée au premier démarrage
```

Le semis remplace le premier administrateur créé au démarrage par `admin@demo.test` (mot de passe démo, sans changement forcé).
Pour une remise à zéro automatique, planifier ces trois commandes (cron) la nuit. Ne jamais utiliser `SEED_PROFILE=demo` ni `DEMO_MODE=1` sur l'instance d'un vrai client.
