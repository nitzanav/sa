-- Empty one profile's book. Other profiles stay. Id sequences are not reset:
-- remaining rows keep their ids. alerts_raw is a temp table in
-- etl/buy_alerts.sql so it is not truncated here. The export writes the
-- remaining state to data/state so the next make database_rebuild does not
-- restore the deleted rows. `make alert:buy-truncate` passes -v profile.
DELETE FROM positions WHERE profile = :'profile';
DELETE FROM alerts WHERE profile = :'profile';

\i etl/export_book.sql
