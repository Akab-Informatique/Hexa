-- Hourly rate per client (null = the firm default, setting billing.defaultHourlyRate, 75.00 when unset).
alter table clients add column if not exists hourly_rate numeric(10,2) check (hourly_rate is null or (hourly_rate >= 0 and hourly_rate <= 1000));

-- Where the price of a billing item came from: 'contract' | 'client' | 'default' | 'manual'. Only client/default time items follow later rate changes.
alter table billing_items add column if not exists rate_source text check (rate_source is null or rate_source in ('contract','client','default','manual'));

-- Existing time items: a client with an active hourly contract rate priced them from it (even 0 = hours included); a 0 $ item without one is a missing rate; any other price was kept as is.
update billing_items b set rate_source = case
    when exists (select 1 from client_contracts c where c.client_id = b.client_id and c.kind = 'hourly' and c.status = 'active' and c.hourly_rate is not null) then 'contract'
    when b.unit_price = 0 then 'default' else 'manual' end
 where b.source = 'time' and b.rate_source is null;

-- Pending time items waiting at 0 $ get the new rate (client rate, else firm default).
update billing_items b set unit_price = coalesce(
      (select k.hourly_rate from clients k where k.id = b.client_id),
      (select (s.value #>> '{}')::numeric from settings s where s.key = 'billing.defaultHourlyRate'), 75)
 where b.source = 'time' and b.status = 'pending' and b.rate_source = 'default' and b.unit_price = 0;
update billing_items b set rate_source = 'client' where b.source = 'time' and b.status = 'pending' and b.rate_source = 'default' and exists (select 1 from clients k where k.id = b.client_id and k.hourly_rate is not null);
