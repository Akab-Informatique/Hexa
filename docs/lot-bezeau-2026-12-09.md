# Lot Bezeau du 2026-12-09 : rapport v0.2.22

Branche `feature/bezeau-lot-2026-12`. Aucun push. Source : les 15 demandes d'Annick Bezeau (rencontre du 2026-12-09).

## Sommaire

Les 15 demandes sont couvertes. Plusieurs étaient déjà en place dans la v0.2.21 (courriel de masse, personnes liées, frais d'administration, notes de crédit, suppression de brouillon). Le lot les a complétées ou corrigées. Ajouts principaux : page Administration > Facturation, section « Pour moi », tableau Temps par client, onglets Tâches standards / Tâches impôts, note libre sous chaque ligne de facture. Les factures montrent maintenant une ligne par tâche (« #N Titre », total des heures). Version 0.2.22, migrations 0056 et 0057, aucune nouvelle permission.

## Les 15 points

| Point | Demande courte | Statut | Ce qui a changé | Fichiers principaux | Tests |
|---|---|---|---|---|---|
| 1 | Courriel à tous les clients | Corrigé + Ajouté | Éditeur gras/lien/paragraphes (rendu serveur après échappement), aperçu fidèle avec pied LCAP, libellé « Envoyer un courriel à tous mes clients », bouton sur la page Clients, désabonnement par client par défaut ou par adresse en option. Déjà là : compteur, exclus, historique, lots de 50. | `lib/massMailCore.ts`, `routes/massMailing.ts`, `MassMailingPage.tsx`, `UnsubscribePage.tsx`, `ClientsPage.tsx` | `massMailing.test.ts`, smoke (désabonnement par dossier puis par adresse) |
| 2 | Type de tâche Impôt, deux sections | Corrigé | Onglets « Tâches standards » et « Tâches impôts » avec filtres et compteurs propres (`GET /api/tasks/counts`). Filtre par type dans « À facturer » déjà conforme. | `routes/tasks.ts`, `TasksPage.tsx`, `TaskDialog.tsx` | smoke, vérification navigateur |
| 3 | Personnes liées | Corrigé + Ajouté | Section « Personnes liées », « Créer et lier une nouvelle personne » (`POST /api/clients` accepte `linkTo`), personnes liées visibles dans une tâche Impôt. Bidirectionnel déjà là. | `ClientLinks`, `routes/clients.ts`, `TaskDialog.tsx` | `lotDLinkedPersons.test.ts`, smoke |
| 4 | Erreurs claires en français | Corrigé | Messages qui disent quoi faire, champ fautif surligné, réponses 400 `{error, message, field}`, erreurs BD, bulles natives du navigateur passées en français. | `errors.ts`, `kit.tsx`, `main.tsx`, `TaskDialog.tsx`, `InvoiceDialog.tsx` | `lotAFieldErrors.test.ts`, `errors.test.ts`, smoke |
| 5 | Admin supprime le temps de tous | Corrigé | L'admin voit toutes les entrées d'une tâche, clique une entrée puis Modifier ou Supprimer avec confirmation. Audit (durée, date, description, propriétaire). Temps facturé refusé avec explication et note de crédit proposée. | `lib/adminTimeEdit.ts`, `errors.ts`, `TaskDialog.tsx` | `lotDAdminTime.test.ts`, smoke |
| 6 | Tableau de bord « Pour moi » | Ajouté | Section en haut : à faire, en retard, échéance cette semaine, heures jour/semaine/mois, facturables, à approuver. Vue Équipe inchangée. | `lib/myNumbers.ts`, `GET /api/team/my-numbers`, `MyNumbers.tsx`, `DashboardsPage.tsx` | `lotDMyNumbers.test.ts`, smoke |
| 7 | Changer le client d'une tâche | Corrigé | Bouton « Changer de client » : recherche, confirmation, nombre d'entrées qui suivent, avertissement sur le temps déjà facturé. Backend déjà complet. | `TaskDialog.tsx` | test pglite existant, smoke |
| 8 | Favicon depuis le logo | Corrigé | Icônes 16/32/180/512 générées et versionnées par le hash du logo. Sans logo stocké : jeu d'icônes par défaut servi par le serveur. | `brandingIcons.ts`, `app.ts`, `licenseGate.ts`, `theme.ts` | `brandingIcons.test.ts`, smoke (16 et 512) |
| 9 | Frais d'administration 5 % | Déjà conforme + complété | Ligne taxable « Frais d'administration (5 %) », case d'exemption par client, article QuickBooks dédié, seulement pour les factures créées après l'activation. Ajouté : carte dans Administration > Facturation. Activé par défaut à 5 %. | `BillingAdminPage.tsx`, `BillingSettings` | smoke (lot B) |
| 10 | Notes de crédit | Corrigé | Le CreditMemo QuickBooks suit maintenant l'article de chaque ligne de facture (frais d'admin = article dédié). Erreurs de synchro QuickBooks en français. | `lib/qbSync.ts`, `CreditNoteDialog.tsx`, `InvoiceDialog.tsx`, `CreditNotesPanel.tsx` | smoke |
| 11 | Administration > Facturation | Ajouté | Nouvelle page `/admin/billing` : taux de base, priorité des taux (tâche > contrat horaire actif > client > base), frais d'admin, lien vers les autres réglages. | `admin/BillingAdminPage.tsx`, `AdminLayout`, `App.tsx`, i18n | smoke |
| 12 | Supprimer un brouillon | Ajouté | Panneau « Brouillons de factures » dans « À facturer » avec confirmation; le temps y revient. Facture envoyée : 409 avec renvoi à la note de crédit. | `DraftInvoices.tsx`, `lib/invoiceDraft.ts` | `invoiceDraftDelete.test.ts`, smoke |
| 13 | Une ligne par tâche | Corrigé | Description « #N Titre » seulement, quantité = total des heures avec unité `h` (1,5 h). Plus de descriptions d'entrées. | `lib/invoiceLines.ts`, `pdfDoc.ts` | `invoiceLines.test.ts`, smoke |
| 14 | Modifier avant envoi | Ajouté | Note libre sous chaque ligne (éditeur et PDF), aperçu PDF redessiné 0,9 s après chaque modification. Le reste existait. | migration 0056, `InvoiceDialog.tsx`, `pdfDoc.ts` | smoke (note enregistrée, aperçu PDF) |
| 15 | Temps par client | Ajouté | Page `/accounting/client-time` : heures totales, facturables, facturées, non facturées; période, type, tri, CSV (audité), détail par tâche. Admins seulement. | `lib/clientTimeReport.ts`, `routes/reports.ts`, `ClientTimePage.tsx` | `clientTimeReport.test.ts` (6), smoke |

## Vérifications

- `npm run typecheck` : OK.
- `npm test` : 400/400 (37 fichiers).
- Smoke sur base neuve (2026-12-11) : 735 PASS, 0 FAIL.
- Vérification navigateur (Playwright, 1280 px et 375 px) : toutes les pages du lot, aucun débordement horizontal à 375 px.
- Smoke du courriel de masse mis à jour : désabonnement par client par défaut, par adresse en option.
- Frais d'administration activés par défaut (5 %); le smoke les désactive au début pour garder ses totaux stables.

## Corrections trouvées par la vérification navigateur

1. Ouvrir une tâche faisait un écran blanc (ordre des hooks React dans `TaskDialog`, aussi dans `InvoiceDialog`) : corrigé.
2. La fenêtre « Entrée de temps » imbriquée était tronquée dans la tâche : `Modal` rendu dans un portail (plein écran, au-dessus de la barre de chrono).
3. Favicon en 404 sans logo stocké : le serveur sert un jeu d'icônes par défaut (16, 32, 180, 512).
4. Barre de chrono mobile par-dessus « Enregistrer » : vérifié à 375 px, le bouton est cliquable.

## Captures

Facture avant (v0.2.21) et après (v0.2.22), mêmes données (trois tâches à plusieurs entrées, une note libre sous la deuxième ligne, frais d'administration 5 %). Le « avant » reprend le gabarit PDF de la v0.2.21 : `#N Titre : desc1; desc2`, quantité sans unité.

| Avant | Après |
|---|---|
| ![Facture avant](lot-bezeau-2026-12-09/avant-facture.png) | ![Facture après](lot-bezeau-2026-12-09/apres-facture.png) |

PDF : [avant](lot-bezeau-2026-12-09/avant-facture.pdf), [après](lot-bezeau-2026-12-09/apres-facture.pdf).

Tableau de bord « Pour moi » : ![bureau](lot-bezeau-2026-12-09/tableau-de-bord-bureau.png) ![mobile](lot-bezeau-2026-12-09/tableau-de-bord-mobile.png)

Tâches standards : ![bureau](lot-bezeau-2026-12-09/taches-standards-bureau.png) ![mobile](lot-bezeau-2026-12-09/taches-standards-mobile.png)

Tâches impôts : ![bureau](lot-bezeau-2026-12-09/taches-impots-bureau.png) ![mobile](lot-bezeau-2026-12-09/taches-impots-mobile.png)

Temps par client : ![bureau](lot-bezeau-2026-12-09/temps-par-client-bureau.png) ![mobile](lot-bezeau-2026-12-09/temps-par-client-mobile.png)

Détail d'un client : ![bureau](lot-bezeau-2026-12-09/temps-par-client-detail-bureau.png) ![mobile](lot-bezeau-2026-12-09/temps-par-client-detail-mobile.png)

## Migrations

- 0056 : `invoice_lines.note` (note libre) et `invoice_lines.unit` (unité `h`). Additive.
- 0057 : entrées « Évolutions du portail » v0.2.22. Additive.

## Nouvelles permissions

Aucune. Le courriel de masse garde `mailing.mass.send`, Administration > Facturation utilise `accounting.invoices.manage`, Temps par client réutilise `accounting.reports.weekly` (admin par défaut).

## Décisions en suspens

- Courriel du client : facultatif aujourd'hui (aucune règle ne l'exigeait). À rendre obligatoire?
- « Pour moi » : « heures facturables » = minutes facturables du mois courant; « cette semaine » = d'aujourd'hui à dimanche. À confirmer avec Annick.
- Onglet « Taux horaire » de Administration > Temps : fait doublon avec la nouvelle page Facturation. À retirer?
- Note de crédit libre : garde l'article QuickBooks par défaut (l'article suit la ligne seulement pour une note créée depuis une facture; l'association se fait par description de ligne).
- Temps par client : entrées sans tâche comptées comme standard, entrées sans client exclues, période limitée à 400 jours; « facturé » = élément de facturation d'une facture envoyée ou payée.
- Modifier une facture par l'API (`PUT /api/accounting/invoices/:id`) sans renvoyer `unit` remet l'unité à vide (« 1,5 » au lieu de « 1,5 h »). L'interface envoie `unit`, donc rien à corriger côté écran; à garder en tête pour les scripts.
- Icônes : si la licence de la console donne l'URL d'un logo mais qu'aucun logo n'est stocké dans l'instance, l'icône par défaut s'affiche (le logo distant n'est pas téléchargé).
- Les liens du tableau de bord ou de « Pour moi » vers `/tasks` ouvrent l'onglet Standards (`?type=impot` pour l'autre).
- Les commits par point ont été faits par des agents en parallèle : un fichier partagé (par exemple `TaskDialog.tsx`, `errors.ts`, i18n) peut porter le morceau d'un autre point.
