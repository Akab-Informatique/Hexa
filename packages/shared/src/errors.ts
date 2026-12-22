import { z } from "zod";

/**
 * Every user-visible error, in Québec French (fr) and English (en).
 * The API answers `{ error: <code>, message: <French text> }`; the web shows `errorText(code, lang)`.
 * Codes are stable snake_case ids: the UI, tests and smoke checks match on them, so never rename one.
 */
type Pair = [fr: string, en: string];
const T: Record<string, Pair> = {
  // ---- Generic / transport ----
  internal: ["Une erreur interne est survenue. Réessayez dans un instant.", "An internal error occurred. Try again in a moment."],
  failed: ["L'opération a échoué.", "The operation failed."],
  unauthorized: ["Votre session a expiré. Reconnectez-vous.", "Your session has expired. Sign in again."],
  forbidden: ["Vous n'avez pas le droit d'effectuer cette action.", "You are not allowed to do this."],
  not_found: ["Introuvable.", "Not found."],
  not_found_or_invoiced: ["Introuvable ou déjà facturé.", "Not found or already invoiced."],
  validation: ["Certaines données sont invalides. Corrigez-les puis réessayez.", "Some data is invalid. Fix it and try again."],
  invalid: ["Données invalides.", "Invalid data."],
  license: ["La licence de l'application n'est pas valide.", "The application licence is not valid."],
  network: ["Impossible de joindre le serveur. Vérifiez votre connexion.", "Cannot reach the server. Check your connection."],
  bad_response: ["Réponse inattendue du serveur. Réessayez dans un instant.", "Unexpected server response. Try again in a moment."],
  server_error: ["Le serveur a rencontré un problème. Réessayez dans un instant.", "The server ran into a problem. Try again in a moment."],
  request_too_large: ["La demande est trop volumineuse.", "The request is too large."],
  json_required: ["La demande est mal formée.", "The request is malformed."],
  cross_origin: ["Demande refusée : elle ne provient pas de l'application.", "Request refused: it does not come from the application."],
  too_many_requests: ["Trop de demandes. Patientez un instant avant de réessayer.", "Too many requests. Wait a moment before trying again."],
  too_many_attempts: ["Trop de tentatives. Patientez avant de réessayer.", "Too many attempts. Wait before trying again."],
  too_many_checks: ["Un instant avant de revérifier.", "Wait a moment before checking again."],
  wait_seconds: ["Patientez quelques secondes avant de réessayer.", "Wait a few seconds before trying again."],
  already_exists: ["Cet élément existe déjà.", "This already exists."],
  nothing_to_update: ["Rien à modifier.", "Nothing to update."],
  nothing_to_change: ["Rien à modifier.", "Nothing to change."],
  // ---- Database ----
  pg_unique: ["Cette valeur existe déjà.", "This value already exists."],
  pg_foreign_key: ["Élément lié introuvable ou encore utilisé.", "The linked item was not found or is still in use."],
  pg_not_null: ["Champ obligatoire manquant.", "A required field is missing."],
  pg_check: ["Valeur refusée.", "Value refused."],
  // ---- Sign-in, password, second factor ----
  invalid_credentials: ["Courriel ou mot de passe incorrect.", "Incorrect email or password."],
  invalid_code: ["Code invalide.", "Invalid code."],
  setup_first: ["Commencez d'abord la configuration de la double authentification.", "Start the two-factor setup first."],
  mfa_required: ["La double authentification est requise pour cette action. Connectez-vous avec votre code d'authentification puis réessayez.", "Two-factor authentication is required for this action. Sign in with your authenticator code and try again."],
  link_invalid: ["Ce lien est invalide ou a expiré.", "This link is invalid or has expired."],
  password_too_short: ["Le mot de passe est trop court.", "The password is too short."],
  password_same: ["Choisissez un mot de passe différent de l'actuel.", "Choose a password different from the current one."],
  current_password_wrong: ["Le mot de passe actuel est incorrect.", "The current password is wrong."],
  user_inactive: ["Cet utilisateur est désactivé.", "This user is inactive."],
  email_used: ["Ce courriel est déjà utilisé par un autre compte.", "This email is already used by another account."],
  // ---- Users, groups, rights ----
  cannot_grant_rights: ["Vous ne pouvez pas accorder des droits que vous n'avez pas.", "You cannot grant rights you do not hold."],
  cannot_modify_user: ["Vous ne pouvez pas modifier un utilisateur qui détient des droits que vous n'avez pas.", "You cannot modify a user who holds rights you do not hold."],
  master_only_change: ["Seul un utilisateur maître peut modifier un utilisateur maître.", "Only a master user can change a master user."],
  master_only_reset: ["Seul un utilisateur maître peut réinitialiser un utilisateur maître.", "Only a master user can reset a master user."],
  self_rights_change: ["Vous ne pouvez pas modifier vos propres groupes ou droits.", "You cannot change your own groups or rights."],
  self_deactivate: ["Vous ne pouvez pas vous désactiver vous-même.", "You cannot deactivate yourself."],
  self_reset_mfa: ["Vous ne pouvez pas réinitialiser votre propre double authentification.", "You cannot reset your own second factor."],
  system_group_undeletable: ["Les groupes système ne peuvent pas être supprimés.", "System groups cannot be deleted."],
  group_locked: ["Ce groupe est verrouillé.", "This group is locked."],
  unknown_group: ["Groupe inconnu.", "Unknown group."],
  unknown_permission: ["Droit inconnu.", "Unknown permission."],
  unknown_provider: ["Fournisseur inconnu.", "Unknown provider."],
  resource_not_staff: ["La ressource doit être un membre actif de l'équipe.", "The resource must be an active staff member."],
  invalid_assignee: ["Une personne assignée est introuvable ou désactivée. Retirez-la et choisissez une autre personne.", "An assignee was not found or is inactive. Remove them and choose someone else."],
  // ---- Branding and images ----
  icon_type: ["L'icône doit être une image PNG, ICO ou WebP.", "The icon must be a PNG, ICO or WebP image."],
  icon_too_large: ["L'icône est trop grande (256 Ko maximum).", "The icon is too large (256 KB maximum)."],
  logo_type_png_jpg: ["Le logo doit être une image PNG ou JPG.", "The logo must be a PNG or JPG image."],
  logo_type: ["Le logo doit être une image PNG, JPG, WebP ou SVG.", "The logo must be a PNG, JPG, WebP or SVG image."],
  logo_too_large_1mb: ["Le logo est trop grand (1 Mo maximum).", "The logo is too large (1 MB maximum)."],
  logo_too_large_400kb: ["Le logo est trop grand (400 Ko maximum).", "The logo is too large (400 KB maximum)."],
  svg_active_content: ["Cette image SVG contient du contenu actif : elle est refusée.", "This SVG image contains active content and is refused."],
  invalid_image: ["Image invalide.", "Invalid image."],
  not_an_image: ["Ce fichier n'est pas une image.", "This file is not an image."],
  not_a_web_page: ["Cette adresse n'est pas une page web.", "This address is not a web page."],
  blocked_address: ["Cette adresse n'est pas permise (seuls les sites publics sont lus).", "This address is not allowed (only public websites are read)."],
  timeout: ["Le site met trop de temps à répondre.", "The website takes too long to answer."],
  too_large: ["Le fichier est trop gros.", "The file is too large."],
  fetch_failed: ["Impossible de lire ce site. Vérifiez l'adresse.", "Could not read this website. Check the address."],
  invalid_url: ["Adresse invalide. Exemple : www.moncabinet.com", "Invalid address. Example: www.myfirm.com"],
  invalid_address: ["Adresse invalide.", "Invalid address."],
  // ---- Updates, integrations ----
  no_update: ["Aucune mise à jour n'est disponible.", "No update is available."],
  run_in_progress: ["Une exécution est déjà en cours.", "A run is already in progress."],
  updater_unreachable: ["Le service de mise à jour est injoignable.", "The updater service is unreachable."],
  already_enabled: ["Déjà activé.", "Already enabled."],
  invalid_option: ["Valeur non permise pour ce réglage.", "This value is not allowed for this setting."],
  mailjet_not_configured: ["Mailjet n'est pas configuré ou activé.", "Mailjet is not set up or not enabled."],
  mailjet_refused: ["Mailjet a refusé la clé d'API ou la clé secrète.", "Mailjet refused the API key or the secret key."],
  mail_failed: ["Le courriel n'a pas pu être envoyé.", "The email could not be sent."],
  public_url_missing: ["L'adresse publique de l'application (PUBLIC_URL) n'est pas réglée sur le serveur.", "The app's public address (PUBLIC_URL) is not set on the server."],
  service_unreachable: ["Le service externe est injoignable. Réessayez plus tard.", "The external service is unreachable. Try again later."],
  state: ["La connexion a expiré ou n'appartient pas à cette session : recommencez.", "The sign-in expired or does not belong to this session: try again."],
  // ---- Microsoft 365 / SharePoint ----
  microsoft_not_configured: ["Microsoft 365 n'est pas configuré.", "Microsoft 365 is not configured."],
  microsoft_refused: ["Microsoft a refusé la connexion.", "Microsoft refused the sign-in."],
  microsoft_error: ["Microsoft 365 a répondu par une erreur.", "Microsoft 365 answered with an error."],
  microsoft_forbidden: ["Microsoft 365 refuse l'accès à cette ressource.", "Microsoft 365 refuses access to this resource."],
  microsoft_no_refresh_token: ["Microsoft n'a pas fourni de jeton de reconnexion : recommencez la connexion.", "Microsoft did not provide a refresh token: sign in again."],
  ms_not_connected: ["Votre compte Microsoft 365 n'est pas connecté.", "Your Microsoft 365 account is not connected."],
  ms_reauth: ["Microsoft demande de vous reconnecter.", "Microsoft asks you to sign in again."],
  mailbox_no_access: ["Microsoft 365 refuse l'accès à cette boîte : vous n'avez pas de droit (accès complet ou délégué) dessus. Si on vient de vous le donner, déconnectez-vous puis reconnectez-vous à Microsoft, et réessayez.", "Microsoft 365 refuses access to this mailbox: you have no right on it (full access or delegate). If you were just given access, disconnect and sign in to Microsoft again, then retry."],
  mailbox_not_allowed: ["Cette boîte n'est pas dans votre liste.", "This mailbox is not in your list."],
  too_many_mailboxes: ["Limite de 10 boîtes partagées atteinte.", "Limit of 10 shared mailboxes reached."],
  attachment_too_large: ["Pièce jointe trop grosse (5 Mo maximum).", "Attachment too large (5 MB maximum)."],
  sharepoint_not_configured: ["SharePoint n'est pas configuré ou activé.", "SharePoint is not set up or not enabled."],
  sharepoint_error: ["SharePoint a répondu par une erreur.", "SharePoint answered with an error."],
  sharepoint_signin_failed: ["La connexion à Microsoft a échoué : vérifiez les identifiants de l'application Microsoft 365.", "Microsoft sign-in failed: check the Microsoft 365 app credentials."],
  sharepoint_site_invalid: ["Adresse du site SharePoint invalide.", "Invalid SharePoint site address."],
  sharepoint_upload_failed: ["L'envoi du fichier vers SharePoint a échoué.", "The upload to SharePoint failed."],
  sharepoint_upload_session: ["SharePoint n'a pas ouvert de session d'envoi.", "SharePoint did not open an upload session."],
  sharepoint_cannot_delete_library: ["Une bibliothèque ne peut pas être supprimée d'ici.", "A library cannot be deleted from here."],
  sharepoint_file_too_large: ["Fichier trop volumineux (4 Mo maximum).", "File too large (4 MB maximum)."],
  choose_folder: ["Choisissez un dossier.", "Choose a folder."],
  clients_view_only: ["Un client n'a que l'accès en lecture.", "Clients get view access only."],
  unknown_principal: ["Utilisateur ou groupe inconnu.", "Unknown user or group."],
  too_many_redirects: ["Ce site redirige trop de fois.", "This website redirects too many times."],
  invalid_path: ["Chemin invalide.", "Invalid path."],
  folder_not_found: ["Ce dossier n'existe pas dans SharePoint.", "That folder does not exist in SharePoint."],
  unknown_library: ["Bibliothèque inconnue.", "Unknown library."],
  // ---- QuickBooks ----
  quickbooks_not_configured: ["QuickBooks n'est pas configuré ou activé.", "QuickBooks is not set up or not enabled."],
  quickbooks_not_connected: ["QuickBooks n'est pas connecté.", "QuickBooks is not connected."],
  quickbooks_error: ["QuickBooks a répondu par une erreur.", "QuickBooks answered with an error."],
  quickbooks_void_failed: ["QuickBooks n'a pas pu annuler cette facture.", "QuickBooks could not void this invoice."],
  qb_reauth: ["QuickBooks demande de se reconnecter.", "QuickBooks asks to connect again."],
  qb_auth: ["QuickBooks a refusé l'accès : reconnectez-vous.", "QuickBooks refused access: connect again."],
  qb_validation: ["QuickBooks a refusé les données envoyées.", "QuickBooks refused the data sent."],
  qb_duplicate: ["Ce document existe déjà dans QuickBooks.", "This document already exists in QuickBooks."],
  qb_stale: ["Ce document a changé dans QuickBooks : rechargez puis réessayez.", "This document changed in QuickBooks: reload and try again."],
  qb_throttled: ["QuickBooks limite les demandes : réessayez dans une minute.", "QuickBooks is limiting requests: try again in a minute."],
  qb_link_failed: ["Le lien avec QuickBooks a échoué.", "The QuickBooks link failed."],
  qb_no_income_account: ["Aucun compte de revenus dans QuickBooks.", "No income account in QuickBooks."],
  qb_docnumber_taken: ["Ce numéro de document existe déjà dans QuickBooks pour un autre client.", "This document number already exists in QuickBooks for another customer."],
  number_all_taken_in_qb: ["Trop de numéros consécutifs sont déjà utilisés dans QuickBooks. Utilisez « Aligner sur QuickBooks » dans les paramètres de facturation.", "Too many consecutive numbers are already used in QuickBooks. Use \"Align with QuickBooks\" in billing settings."],
  qb_customer_not_linked: ["Ce client n'est pas lié à QuickBooks (synchronisation des clients désactivée).", "This client is not linked to QuickBooks (customer sync is off)."],
  intuit_refused: ["Intuit a refusé la connexion (vérifiez l'ID et le secret).", "Intuit refused the connection (check the ID and secret)."],
  item_not_found: ["Article introuvable : synchronisez les articles d'abord.", "Item not found: sync the items first."],
  // ---- Clients, contacts, contracts, services ----
  client_required: ["Le client est obligatoire. Choisissez un client dans la liste pour continuer.", "The client is required. Choose a client from the list to continue."],
  client_inactive: ["Ce client est inactif.", "This client is inactive."],
  bad_client: ["Client invalide.", "Invalid client."],
  bad_kinds: ["Types invalides.", "Invalid kinds."],
  bad_year: ["Année invalide.", "Invalid year."],
  client_parent_self: ["Un client ne peut pas être son propre parent.", "A client cannot be its own parent."],
  client_refer_self: ["Un client ne peut pas se référer lui-même.", "A client cannot refer itself."],
  client_has_history: ["Ce client a un historique : désactivez-le plutôt que de le supprimer.", "This client has history: deactivate it instead of deleting it."],
  unknown_parent: ["Le client parent est introuvable. Choisissez un client parent dans la liste.", "The parent client was not found. Choose a parent client from the list."],
  unknown_referrer: ["Le client référent est introuvable. Choisissez un client dans la liste ou videz ce champ.", "The referring client was not found. Choose a client from the list or clear the field."],
  unknown_class: ["Classe de clients inconnue.", "Unknown client class."],
  unknown_user: ["Utilisateur inconnu.", "Unknown user."],
  unknown_type: ["Type inconnu.", "Unknown type."],
  self: ["Un client ne peut pas être lié à lui-même.", "A client cannot be linked to itself."],
  cycle: ["Ce lien créerait une boucle dans la hiérarchie des clients.", "This link would create a loop in the client hierarchy."],
  too_deep: ["La hiérarchie des clients est trop profonde.", "The client hierarchy is too deep."],
  already_linked: ["Ces clients sont déjà liés.", "These clients are already linked."],
  cannot_link_self: ["Un client ne peut pas être lié à lui-même.", "A client cannot be linked to itself."],
  label_required: ["L'étiquette est obligatoire. Précisez le lien (par exemple « associé ») pour continuer.", "The label is required. Describe the link (for example \"partner\") to continue."],
  contact_email_missing: ["Ce contact n'a pas de courriel valide.", "This contact has no valid email."],
  contact_no_email: ["Ce contact n'a pas de courriel.", "This contact has no email."],
  no_billing_contact: ["Aucune personne ressource pour la facturation.", "No billing contact."],
  contract_dates: ["La fin doit être après le début.", "The end must be after the start."],
  contract_dates_services: ["Un service sortirait de la durée du contrat.", "A service would fall outside the contract term."],
  contract_billed: ["Ce contrat a déjà généré de la facturation : arrêtez-le plutôt que de le supprimer.", "This contract has already billed: stop it instead of deleting it."],
  contract_not_recurring: ["Seul un contrat de services récurrents a des services.", "Only a recurring-services contract has services."],
  service_dates: ["La date de fin doit être après le début.", "The end must be after the start."],
  service_outside_term: ["La date du service doit être dans la durée du contrat.", "The service date must be within the contract term."],
  service_inactive: ["Ce service est désactivé : il ne peut plus être ajouté.", "This service is turned off: it can no longer be added."],
  service_is_product: ["Ce service est un produit (vente unique), pas un service récurrent.", "This service is a product (one-time sale), not a recurring service."],
  not_a_product: ["Ce service n'est pas un produit.", "This service is not a product."],
  service_not_found: ["Service introuvable.", "Service not found."],
  service_exists: ["Un service portant ce nom existe déjà.", "A service with this name already exists."],
  service_in_use: ["Ce service est utilisé : désactivez-le plutôt que de le supprimer.", "This service is in use: turn it off instead of deleting it."],
  price_invalid: ["Prix invalide (0 à 1 000 000 $).", "Invalid price (0 to $1,000,000)."],
  quantity_invalid: ["Quantité invalide (0,01 à 1000, 2 décimales).", "Invalid quantity (0.01 to 1000, 2 decimals)."],
  total_zero: ["Le total ne peut pas être 0 $.", "The total cannot be $0."],
  total_too_large: ["Le total dépasse 1 000 000 $.", "The total is over $1,000,000."],
  duplicate_recent: ["Cette vente vient d'être enregistrée.", "This sale was just recorded."],
  // ---- Invoicing, payments, credit notes ----
  invoice_cannot_send: ["Cette facture ne peut pas être envoyée dans son état actuel.", "This invoice cannot be sent in its current state."],
  invoice_action_refused: ["Cette action est impossible dans l'état actuel de la facture.", "This action is not possible in the invoice's current state."],
  invoice_has_payments: ["Une facture qui a des paiements ne peut pas être annulée.", "An invoice with payments cannot be voided."],
  invoice_not_sent: ["La facture doit d'abord être envoyée.", "The invoice must be sent first."],
  invoice_not_of_client: ["Cette facture n'appartient pas à ce client.", "This invoice does not belong to this client."],
  payment_exceeds_balance: ["Le paiement dépasse le solde de la facture.", "The payment is more than the invoice balance."],
  credit_exceeds_balance: ["La note de crédit dépasse le solde de la facture.", "The credit note is more than the invoice balance."],
  credit_note_empty: ["La note de crédit est vide.", "The credit note is empty."],
  credit_note_not_issued: ["La note de crédit n'est pas émise.", "The credit note is not issued."],
  already_void: ["Déjà annulée.", "Already void."],
  cannot_apply: ["Cette note de crédit ne peut pas être appliquée.", "This credit note cannot be applied."],
  only_drafts_can_be_edited: ["Seul un brouillon peut être modifié.", "Only a draft can be edited."],
  only_drafts_can_be_issued: ["Seul un brouillon peut être émis.", "Only a draft can be issued."],
  already_sending: ["Cet envoi est déjà en cours.", "This is already being sent."],
  nothing_due: ["Cette facture n'est pas en retard.", "This invoice is not late."],
  number_not_forward: ["Le prochain numéro doit être supérieur au dernier numéro utilisé.", "The next number must be higher than the last number used."],
  number_allocation_failed: ["Impossible d'attribuer un numéro. Réessayez.", "Could not assign a number. Try again."],
  no_items: ["Aucun élément à facturer.", "No items to invoice."],
  amount_required: ["Indiquez un montant.", "Enter an amount."],
  billable_too_high: ["Le montant facturable dépasse le total.", "The billable amount is more than the total."],
  duplicate_levels: ["Les niveaux de rappel doivent être différents.", "The reminder levels must be different."],
  // ---- Time, timesheets, payroll ----
  timesheet_locked: ["La semaine est envoyée : elle ne peut plus être modifiée.", "The week is sent: it can no longer be changed."],
  timer_entry_locked: ["Cette entrée n'est plus modifiable (semaine envoyée ou approuvée).", "This entry can no longer be changed (week sent or approved)."],
  billing_item_invoiced: ["Une des lignes est déjà facturée ou liée à une facture (même brouillon) : retirez-la de la facture ou supprimez le brouillon d'abord. Rien n'a été supprimé.", "One of the lines is already invoiced or linked to an invoice (even a draft): remove it from the invoice or delete the draft first. Nothing was deleted."],
  entry_invoiced: ["Ce temps est déjà facturé : il ne peut plus être modifié.", "This time is already invoiced and can no longer be changed."],
  entry_billed: ["Ce temps est déjà approuvé ou exclu dans les éléments à facturer : il ne peut plus être modifié.", "This time was already approved or excluded in the items to bill and can no longer be changed."],
  day_total_exceeded: ["Le total de cette journée dépasserait 24 h.", "The total for this day would exceed 24 h."],
  already_logged: ["Ce temps est déjà saisi.", "This time is already logged."],
  workday_exists: ["Il y a déjà une journée de travail ce jour-là.", "There is already a work day on that date."],
  workday_times_required: ["Indiquez l'heure de début et de fin.", "Enter the start and end time."],
  workday_times_invalid: ["La fin doit être après le début.", "The end must be after the start."],
  hr_wage_missing: ["Le salaire horaire n'est pas inscrit au dossier RH.", "The hourly wage is not set in the HR file."],
  holiday_no_basis: ["Aucune semaine complète avant ce férié : pas de paie à calculer.", "No complete week before this holiday: no pay to work out."],
  week_empty: ["La semaine est vide.", "The week is empty."],
  week_paid: ["La semaine est payée : annulez d'abord le paiement.", "The week is paid: undo the payment first."],
  bank_exceeds_day: ["Les heures en banque dépassent la journée.", "Banked hours exceed the day."],
  travel_client_required: ["Un déplacement facturable demande un client.", "A billable trip needs a client."],
  minutes_required: ["Indiquez la durée.", "Enter the duration."],
  hours_required: ["Indiquez le nombre d'heures.", "Enter the number of hours."],
  hours_invalid: ["Nombre d'heures invalide.", "Invalid number of hours."],
  not_reopenable: ["Cette semaine n'est pas envoyée ni approuvée.", "This week is neither sent nor approved."],
  not_submitted: ["Cette semaine n'a pas été envoyée.", "This week has not been sent."],
  nothing_to_submit: ["Il n'y a rien à envoyer.", "There is nothing to send."],
  own_time: ["Vous ne pouvez pas approuver votre propre temps.", "You cannot approve your own time."],
  cannot_move_week: ["Cette entrée ne peut pas être déplacée dans une autre semaine.", "This entry cannot be moved to another week."],
  time_cannot_be_dropped: ["Ce temps ne peut pas être retiré de la facturation.", "This time cannot be dropped from billing."],
  date_invalid: ["Date invalide.", "Invalid date."],
  invalid_date: ["Date invalide.", "Invalid date."],
  period_invalid: ["Période invalide.", "Invalid period."],
  period_required: ["Indiquez une période.", "Enter a period."],
  period_too_long: ["La période est trop longue.", "The period is too long."],
  range_invalid: ["Plage de dates invalide.", "Invalid date range."],
  end_before_start: ["La date de fin est avant la date de début.", "The end date is before the start date."],
  event_times: ["L'heure de fin doit être après l'heure de début.", "The end time must be after the start time."],
  reason_required: ["Indiquez un motif.", "Enter a reason."],
  snooze_in_the_past: ["La date de report est dans le passé.", "The snooze date is in the past."],
  // ---- Timer ----
  task_closed_no_timer: ["Cette tâche est fermée : on ne peut pas y démarrer un chrono. Rouvrez-la d'abord.", "This task is closed: a timer cannot be started on it. Reopen it first."],
  timer_stopped_not_saved: ["Le chrono a été arrêté, mais le temps n'a pas pu être enregistré.", "The timer was stopped, but the time could not be saved."],
  timer_running_confirm: ["Un chrono est en cours sur cette tâche : choisissez d'enregistrer ou non ce temps avant de fermer.", "A timer is running on this task: choose whether to save its time before closing."],
  timer_running: ["Un chronomètre est déjà en marche : arrêtez-le d'abord.", "A timer is already running: stop it first."],
  no_timer: ["Aucun chronomètre en marche.", "No timer is running."],
  // ---- Expenses ----
  own_expense: ["Vous ne pouvez pas approuver vos propres dépenses.", "You cannot approve your own expenses."],
  expense_billed: ["Cette dépense est déjà facturée.", "This expense is already billed."],
  expense_out_of_period: ["La date de la dépense est hors de la période du rapport.", "The expense date is outside the report period."],
  report_submitted: ["Ce rapport est envoyé : il ne peut plus être modifié.", "This report is sent: it can no longer be changed."],
  report_period_items: ["Des dépenses du rapport sortent de la nouvelle période.", "Some of the report's expenses fall outside the new period."],
  km_required: ["Indiquez les kilomètres.", "Enter the kilometres."],
  mileage_places_required: ["Indiquez le lieu de départ et d'arrivée.", "Enter the start and end places."],
  receipt_type: ["Format de reçu refusé : PDF, JPG ou PNG seulement.", "Receipt format refused: PDF, JPG or PNG only."],
  too_many_favorites: ["Limite de favoris atteinte.", "Favourites limit reached."],
  type_in_use: ["Ce type est utilisé : désactivez-le plutôt que de le supprimer.", "This type is in use: turn it off instead of deleting it."],
  type_required: ["Ce type fixe une règle : on ne peut pas le supprimer.", "This type sets a rule: it cannot be deleted."],
  item_locked: ["Cet élément est verrouillé.", "This item is locked."],
  not_editable: ["Cet élément ne peut plus être modifié.", "This item can no longer be edited."],
  // ---- Bills (vendor bills, client bill deposit and approval) ----
  self_approval_forbidden: ["Vous ne pouvez pas approuver une facture que vous avez déposée.", "You cannot approve a bill you deposited."],
  second_approver_must_differ: ["La deuxième approbation doit venir d'une autre personne.", "The second approval must come from a different person."],
  invalid_status: ["Action impossible dans l'état actuel de la facture.", "Not possible in the bill's current state."],
  vendor_required: ["Fournisseur requis.", "Vendor required."],
  number_required: ["Numéro de facture requis.", "Bill number required."],
  date_required: ["Date requise.", "Date required."],
  total_required: ["Total requis.", "Total required."],
  lines_required: ["Ajoutez au moins une ligne de répartition.", "Add at least one allocation line."],
  line_centre_required: ["Chaque ligne doit avoir un centre.", "Every line needs a centre."],
  line_account_required: ["Chaque ligne doit avoir un poste.", "Every line needs an account."],
  line_account_not_allowed: ["Un poste choisi n'est pas permis pour son centre.", "An account is not allowed for its centre."],
  line_amount_invalid: ["Montant de ligne invalide.", "Invalid line amount."],
  lines_sum_mismatch: ["La somme des lignes doit égaler le total de la facture.", "The lines must add up to the bill total."],
  unknown_centre_or_account: ["Centre ou poste inconnu.", "Unknown centre or account."],
  // ---- Files and imports ----
  file_required: ["Au moins une pièce jointe est requise.", "At least one attachment is required."],
  raw_upload_required: ["Envoyez le fichier tel quel.", "Send the file as is."],
  too_many_files: ["Trop de pièces jointes (10 maximum).", "Too many attachments (10 maximum)."],
  file_too_large: ["Fichier trop volumineux (15 Mo max).", "File too large (15 MB max)."],
  file_type_refused: ["Format refusé : PDF, JPG ou PNG seulement.", "Format refused: PDF, JPG or PNG only."],
  empty_file: ["Fichier vide.", "Empty file."],
  unreadable_file: ["Ce fichier est illisible.", "This file is unreadable."],
  not_xlsx: ["Ce fichier n'est pas un classeur Excel (.xlsx).", "This file is not an Excel workbook (.xlsx)."],
  xlsx_too_large: ["Ce classeur Excel est trop volumineux.", "This Excel workbook is too large."],
  no_sheet: ["Le classeur ne contient aucune feuille.", "The workbook has no sheet."],
  time_import_headers: ["Colonnes introuvables. La première ligne doit contenir : Dates, Employé, Clients, Heures, Services, Commentaires, Facturation.", "Columns not found. The first row must contain: Dates, Employé, Clients, Heures, Services, Commentaires, Facturation."],
  time_import_empty: ["Aucune ligne de temps dans ce fichier.", "No time row in this file."],
  time_import_not_ready: ["Il reste des choix à faire avant d'importer.", "Some choices are still needed before importing."],
  time_import_not_balanced: ["Les totaux ne concordent pas avec le fichier : rien n'a été importé.", "The totals do not match the file: nothing was imported."],
  time_import_changed: ["Le fichier n'est pas celui qui a été analysé : recommencez l'analyse.", "This is not the file that was analysed: analyse it again."],
  time_import_confirm_mismatch: ["Les données ont changé depuis l'aperçu : relancez l'aperçu puis confirmez.", "The data changed since the preview: preview again, then confirm."],
  time_import_nothing: ["Aucune ligne à importer.", "There is nothing to import."],
  time_import_verify_failed: ["La vérification après écriture a échoué : rien n'a été importé.", "The check after writing failed: nothing was imported."],
  time_import_undo_blocked: ["Impossible d'annuler cet import : du temps a été approuvé, exclu, facturé ou modifié depuis.", "This import cannot be undone: some time was approved, excluded, invoiced or changed since."],
  time_import_already_undone: ["Cet import est déjà annulé.", "This import was already undone."],
  header_row_empty: ["La ligne d'en-tête est vide.", "The header row is empty."],
  invalid_header_row: ["La ligne d'en-tête est invalide.", "The header row is invalid."],
  no_centres: ["Aucun centre trouvé dans le fichier.", "No centre found in the file."],
  no_accounts: ["Aucun poste trouvé dans le fichier.", "No account found in the file."],
  too_many_centres: ["Trop de centres dans le fichier.", "Too many centres in the file."],
  too_many_accounts: ["Trop de postes dans le fichier.", "Too many accounts in the file."],
  import_has_errors: ["Le fichier contient des erreurs : corrigez-les puis réimportez.", "The file has errors: fix them and import again."],
  invalid_sop: ["Procédure invalide.", "Invalid procedure."],
  // ---- Misc routes ----
  dependency_loop: ["Cette dépendance créerait une boucle.", "This dependency would create a loop."],
  task_depends_self: ["Une tâche ne peut pas dépendre d'elle-même.", "A task cannot depend on itself."],
  merge_self: ["Une tâche ne peut pas être fusionnée dans elle-même.", "A task cannot be merged into itself."],
  merge_nothing: ["Choisissez au moins une tâche à fusionner.", "Choose at least one task to merge."],
  merge_client_mismatch: ["Les tâches à fusionner doivent appartenir au même client.", "Tasks to merge must belong to the same client."],
  merge_already_merged: ["Une de ces tâches a déjà été fusionnée.", "One of these tasks was already merged."],
  merge_into_subtask: ["Une tâche ne peut pas être fusionnée dans une de ses propres sous-tâches.", "A task cannot be merged into one of its own sub-tasks."],
  task_merged: ["Cette tâche a été fusionnée dans une autre : elle est en lecture seule.", "This task was merged into another one: it is read-only."],
  task_waiting: ["Cette tâche attend une autre tâche qui n'est pas terminée.", "This task is waiting for another task that is not done."],
  checklist_order_mismatch: ["La liste a changé : rechargez la tâche puis réessayez.", "The list changed: reload the task and try again."],
  invalid_tag: ["Ce collègue ne peut pas être tagué sur cette tâche.", "This colleague cannot be tagged on this task."],
  checklist_incomplete: ["Terminez d'abord la liste de vérification.", "Complete the checklist first."],
  dashboard_locked: ["Ce tableau de bord est verrouillé.", "This dashboard is locked."],
  rule_disabled: ["Cette règle est désactivée.", "This rule is turned off."],
  too_many_rules: ["Limite de règles atteinte.", "Rules limit reached."],
  key_exists: ["Cette clé existe déjà.", "This key already exists."],
  name_required: ["Le nom est obligatoire.", "The name is required."],
  builtin_always_shared: ["Un élément intégré est toujours partagé.", "A built-in item is always shared."],
  builtin_cannot_be_deleted: ["Un élément intégré ne peut pas être supprimé.", "A built-in item cannot be deleted."],
  not_continuous: ["Les éléments choisis ne sont pas consécutifs.", "The chosen items are not consecutive."],
  // lot C
  mass_mail_confirm_required: ["Confirmez l'envoi avant de continuer.", "Confirm the sending before continuing."],
  mass_mail_count_changed: ["La liste des destinataires a changé : relancez l'aperçu avant d'envoyer.", "The recipient list has changed: run the preview again before sending."],
  mass_mail_no_recipients: ["Aucun destinataire ne correspond à ces filtres.", "No recipient matches these filters."],
  mass_mail_attachment_type: ["Pièce jointe refusée : seuls les fichiers PDF, PNG, JPG, DOCX et XLSX sont acceptés.", "Attachment refused: only PDF, PNG, JPG, DOCX and XLSX files are accepted."],
  mass_mail_attachment_too_large: ["La pièce jointe dépasse 5 Mo.", "The attachment is over 5 MB."],
  mass_mail_firm_address_missing: ["Ajoutez l'adresse postale du cabinet (Comptabilité > Paramètres de facturation) : la loi anti-pourriel l'exige dans chaque courriel.", "Add the firm's mailing address (Accounting > Billing settings): the anti-spam law requires it in every email."],
  unsubscribe_invalid: ["Ce lien de désabonnement n'est pas valide.", "This unsubscribe link is not valid."],
  // lot B
  invoice_not_draft: ["Seul un brouillon peut être supprimé. Pour une facture envoyée, payée ou annulée, émettez une note de crédit.", "Only a draft can be deleted. For an invoice that was sent, paid or voided, issue a credit note."],
  no_lines: ["La facture n'a aucune ligne. Ajoutez au moins une ligne avec une description pour continuer.", "The invoice has no line. Add at least one line with a description to continue."],
  // lot E
  invoice_is_draft: ["La facture est un brouillon : envoyez-la d'abord.", "The invoice is a draft: send it first."],
  invoice_is_void: ["La facture est annulée.", "The invoice is void."],
  credit_no_lines: ["Choisissez au moins une ligne à créditer.", "Choose at least one line to credit."],
  credit_line_invalid: ["Ligne de facture invalide pour un crédit.", "Invalid invoice line for a credit."],
  credit_quantity_exceeds: ["La quantité ou le montant dépasse celui de la ligne de facture.", "The quantity or amount is more than the invoice line."],
  report_range_invalid: ["Période invalide (36 semaines maximum).", "Invalid period (36 weeks maximum)."],
  // v0.2.22 lot E
  client_time_range_invalid: ["Période invalide : indiquez une date de début et une date de fin (400 jours maximum, la fin après le début).", "Invalid period: give a start and an end date (400 days maximum, end after start)."],
  client_time_filter_invalid: ["Filtre invalide : choisissez Tous, Standard ou Impôt.", "Invalid filter: choose All, Standard or Tax."],

  // lot D
  entry_on_sent_invoice: ["Ce temps est déjà facturé : il figure sur une facture émise et ne peut pas être modifié ni supprimé, sinon la facture ne correspondrait plus au temps saisi. Pour corriger le montant, créez une note de crédit sur cette facture.", "This time is already invoiced: it is on an issued invoice and cannot be changed or deleted, otherwise the invoice would no longer match the time logged. To correct the amount, create a credit note on that invoice."],
  entry_on_draft_invoice: ["Ce temps est sur une facture brouillon : retirez-le de la facture (ou supprimez le brouillon dans « À facturer ») avant de le modifier ou de le supprimer.", "This time is on a draft invoice: remove it from the invoice (or delete the draft in \"To invoice\") before changing or deleting it."],
  task_rate_forbidden: ["Vous n'avez pas le droit de modifier le taux horaire de la tâche.", "You are not allowed to change the task hourly rate."],
};

export const ERRORS: Record<string, { fr: string; en: string }> = Object.fromEntries(Object.entries(T).map(([k, [fr, en]]) => [k, { fr, en }]));
export type Lang = "fr" | "en";

/** snake_case ids look like codes; anything with spaces or capitals is a sentence. */
export const looksLikeCode = (s: string) => /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(s);

/** The text to show for a code. A known code gives its translation; an unknown code gives a generic message; a sentence is returned as is. */
export function errorText(codeOrMessage: string | null | undefined, lang: Lang = "fr"): string {
  const s = (codeOrMessage ?? "").trim();
  if (!s) return ERRORS.failed![lang];
  const known = Object.prototype.hasOwnProperty.call(ERRORS, s) ? ERRORS[s] : undefined;
  if (known) return known[lang];
  if (looksLikeCode(s)) return lang === "en" ? "Something went wrong. Try again." : "Une erreur est survenue. Réessayez.";
  return s;
}

// ---------- Database (pg) errors ----------
const PG: Record<string, { status: 400 | 404 | 409; error: string }> = {
  "23505": { status: 409, error: "pg_unique" },
  "23503": { status: 409, error: "pg_foreign_key" },
  "23502": { status: 400, error: "pg_not_null" },
  "23514": { status: 400, error: "pg_check" },
  "22P02": { status: 404, error: "not_found" },
};
/** Maps a Postgres error code (SQLSTATE) to the API status and error code; null when it is not one we translate. */
export const pgError = (sqlState: string | undefined) => (sqlState ? PG[sqlState] ?? null : null);

// ---------- Zod (validation) in French ----------
/** French names for the field names the forms send. Unknown names are shown as they are. */
export const FIELD_LABELS: Record<string, string> = {
  name: "Nom", firstName: "Prénom", lastName: "Nom de famille", email: "Courriel", phone: "Téléphone", password: "Mot de passe", title: "Titre",
  description: "Description", notes: "Notes", note: "Note", status: "Statut", clientId: "Client", client: "Client", userId: "Utilisateur", assigneeId: "Personne assignée",
  assigneeIds: "Personnes assignées", dueDate: "Échéance", dueTime: "Heure d'échéance", startDate: "Date de début", endDate: "Date de fin", date: "Date",
  workDate: "Date", spentOn: "Date de la dépense", periodStart: "Début de la période", periodEnd: "Fin de la période", start: "Début", end: "Fin",
  startTime: "Heure de début", endTime: "Heure de fin", minutes: "Minutes", hours: "Heures", amount: "Montant", total: "Total", price: "Prix",
  unitPrice: "Prix unitaire", quantity: "Quantité", km: "Kilomètres", typeKey: "Type", type: "Type", kind: "Genre", category: "Catégorie", priority: "Priorité",
  estimateMinutes: "Estimation (minutes)", hourlyRate: "Taux horaire", billable: "Facturable", serviceId: "Service", contactId: "Contact", parentId: "Client parent",
  referralClientId: "Client référent", address: "Adresse", city: "Ville", postalCode: "Code postal", province: "Province", country: "Pays", website: "Site web",
  legalName: "Raison sociale", businessNumber: "Numéro d'entreprise", url: "Adresse web", code: "Code", label: "Étiquette", text: "Texte", body: "Contenu",
  subject: "Objet", to: "Destinataire", lang: "Langue", reason: "Motif", comment: "Commentaire", vendor: "Fournisseur", number: "Numéro", lines: "Lignes",
  centreId: "Centre", accountId: "Poste", amountCents: "Montant", sortOrder: "Ordre", position: "Position", color: "Couleur", key: "Clé", value: "Valeur",
  currentPassword: "Mot de passe actuel", newPassword: "Nouveau mot de passe", appName: "Nom de l'application", primaryColor: "Couleur principale",
  accentColor: "Couleur d'accent", logoUrl: "Logo", faviconUrl: "Icône", supportEmail: "Courriel de soutien", groupIds: "Groupes", permissions: "Droits",
  taskId: "Tâche", projectId: "Projet", contractId: "Contrat", invoiceId: "Facture", cadence: "Fréquence", weekday: "Jour de la semaine", dayOfMonth: "Jour du mois",
  titleTemplate: "Modèle du titre", bullets: "Points", scope: "Portée", confirm: "Confirmation", ids: "Éléments", id: "Identifiant", limit: "Limite", page: "Page",
};
const fieldLabel = (path: (string | number)[]): string => {
  const last = [...path].reverse().find((p) => typeof p === "string") as string | undefined;
  return last ? FIELD_LABELS[last] ?? last : "";
};

const TYPE_FR: Record<string, string> = { string: "du texte", number: "un nombre", integer: "un entier", boolean: "oui ou non", date: "une date", array: "une liste", object: "un objet", bigint: "un entier", nan: "un nombre", null: "vide", undefined: "une valeur" };

/** Zod error map in Québec French. Install with z.setErrorMap(frZodErrorMap) (or pass it per parse). */
export const frZodErrorMap: z.ZodErrorMap = (issue, ctx) => {
  const C = z.ZodIssueCode;
  const plural = (n: number | bigint, one: string, many: string) => (Number(n) > 1 ? many : one);
  switch (issue.code) {
    case C.invalid_type:
      if (issue.received === "undefined" || issue.received === "null") return { message: "Ce champ est obligatoire" };
      return { message: `Valeur de type incorrect (attendu : ${TYPE_FR[issue.expected] ?? "une autre valeur"})` };
    case C.invalid_literal:
    case C.invalid_enum_value:
      return { message: "Valeur non permise" };
    case C.unrecognized_keys:
      return { message: "Champ non reconnu" };
    case C.invalid_union:
    case C.invalid_union_discriminator:
      return { message: "Valeur invalide" };
    case C.invalid_arguments:
    case C.invalid_return_type:
      return { message: "Valeur invalide" };
    case C.invalid_date:
      return { message: "Date invalide" };
    case C.invalid_string: {
      const v = issue.validation;
      if (v === "email") return { message: "Adresse courriel invalide" };
      if (v === "url") return { message: "Adresse web invalide" };
      if (v === "uuid" || v === "cuid" || v === "cuid2" || v === "ulid") return { message: "Identifiant invalide" };
      if (v === "datetime") return { message: "Date et heure invalides" };
      if (v === "date") return { message: "Date invalide" };
      if (v === "time") return { message: "Heure invalide" };
      if (v === "ip") return { message: "Adresse IP invalide" };
      if (typeof v === "object" && "startsWith" in v) return { message: `Doit commencer par « ${v.startsWith} »` };
      if (typeof v === "object" && "endsWith" in v) return { message: `Doit se terminer par « ${v.endsWith} »` };
      if (typeof v === "object" && "includes" in v) return { message: `Doit contenir « ${v.includes} »` };
      return { message: "Format invalide" };
    }
    case C.too_small: {
      const n = issue.minimum;
      if (issue.type === "string") return { message: Number(n) <= 1 ? "Ce champ est obligatoire" : `Doit contenir au moins ${n} caractères` };
      if (issue.type === "array") return { message: Number(n) <= 1 ? "Ajoutez au moins un élément" : `Doit contenir au moins ${n} éléments` };
      if (issue.type === "date") return { message: "Date trop tôt" };
      return { message: issue.inclusive ? `Doit être d'au moins ${n}` : `Doit être supérieur à ${n}` };
    }
    case C.too_big: {
      const n = issue.maximum;
      if (issue.type === "string") return { message: `Doit contenir au plus ${n} ${plural(Number(n), "caractère", "caractères")}` };
      if (issue.type === "array") return { message: `Doit contenir au plus ${n} ${plural(Number(n), "élément", "éléments")}` };
      if (issue.type === "date") return { message: "Date trop tard" };
      return { message: issue.inclusive ? `Doit être d'au plus ${n}` : `Doit être inférieur à ${n}` };
    }
    case C.invalid_intersection_types:
      return { message: "Valeur invalide" };
    case C.not_multiple_of:
      return { message: `Doit être un multiple de ${issue.multipleOf}` };
    case C.not_finite:
      return { message: "Nombre invalide" };
    case C.custom:
      return { message: ctx.defaultError === "Invalid input" ? "Valeur invalide" : ctx.defaultError };
    default:
      return { message: "Valeur invalide" };
  }
};

export interface FieldIssue { path: string; message: string }

/** The form field a known validation code is about, so the screen can highlight it (`field` in the API answer). */
export const ERROR_FIELDS: Record<string, string> = {
  client_required: "clientId", no_lines: "lines", label_required: "label", unknown_parent: "parentId", unknown_referrer: "referralClientId",
  client_parent_self: "parentId", client_refer_self: "referralClientId", invalid_assignee: "assigneeIds", unknown_class: "classKey",
  task_depends_self: "waitsForId", dependency_loop: "waitsForId", email_used: "email", password_too_short: "password",
};
export const errorField = (code: string | null | undefined): string | undefined => (code && Object.prototype.hasOwnProperty.call(ERROR_FIELDS, code) ? ERROR_FIELDS[code] : undefined);

/** What a person must do when a field is empty, in French, with the field's name (« Le champ « Courriel » est obligatoire... »). */
const REQUIRED_SPECIFIC: Record<string, string> = {
  email: "Le courriel est obligatoire. Entrez une adresse courriel pour continuer.",
  clientId: "Le client est obligatoire. Choisissez un client dans la liste pour continuer.",
  title: "Le titre est obligatoire. Entrez un titre pour continuer.",
  name: "Le nom est obligatoire. Entrez un nom pour continuer.",
  lines: "La facture n'a aucune ligne. Ajoutez au moins une ligne avec une description pour continuer.",
};
export function requiredMessage(field: string, label?: string): string {
  if (Object.prototype.hasOwnProperty.call(REQUIRED_SPECIFIC, field)) return REQUIRED_SPECIFIC[field]!;
  const name = label ?? FIELD_LABELS[field] ?? field;
  return `Le champ « ${name} » est obligatoire. Remplissez-le pour continuer.`;
}
const REQUIRED_RAW = new Set(["Ce champ est obligatoire", "Ajoutez au moins un élément"]);
/** A ZodError as readable French: the list of field issues and one sentence ("Nom : Ce champ est obligatoire; ..."). */
export function zodIssues(err: z.ZodError): { fields: FieldIssue[]; message: string; field: string } {
  const lastName = (path: (string | number)[]) => [...path].reverse().find((p) => typeof p === "string") as string | undefined;
  const fields = err.issues.map((i) => ({ path: i.path.join("."), message: REQUIRED_RAW.has(i.message) && lastName(i.path) ? requiredMessage(lastName(i.path)!, fieldLabel(i.path)) : i.message }));
  const message = err.issues.map((i) => {
    const f = fieldLabel(i.path);
    const last = [...i.path].reverse().find((p) => typeof p === "string") as string | undefined;
    if (REQUIRED_RAW.has(i.message)) return last ? requiredMessage(last, f) : i.message;
    return f ? `${f} : ${i.message}. Corrigez ce champ puis réessayez.` : i.message;
  }).join(" ");
  return { fields, message, field: fields[0]?.path ?? "" };
}
