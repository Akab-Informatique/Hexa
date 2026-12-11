-- Lot B (v0.2.22): a free note under each invoice line (point 14) and the unit of the quantity ('h' = hours, shown « 1,5 h » on the PDF). Additive only.
alter table invoice_lines add column if not exists note text not null default '';
alter table invoice_lines add column if not exists unit text not null default '';
-- Lines made from time keep showing plain numbers on already created invoices (unit stays empty): nothing is rewritten.
