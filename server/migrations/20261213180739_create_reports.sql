CREATE TABLE reports ( -- A saved roof analysis, opened again from its link (/rapport/<id>).
    -- Short random id, the last part of the link.
    id         TEXT      PRIMARY KEY NOT NULL,
    -- The address as the user searched it.
    address    TEXT      NOT NULL CHECK (length(address) BETWEEN 1 AND 200),
    -- Map centre, WGS84 degrees.
    lat        REAL      NOT NULL,
    lon        REAL      NOT NULL,
    -- The chosen building, panels and economy settings, plus the key numbers when it was saved
    -- (written and read by the web app: `ReportConfig` in web/app/lib/report.ts).
    config     JSON      NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00'))
);
