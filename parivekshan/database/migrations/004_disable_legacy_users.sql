-- Ensure legacy seed.sql roles (collector, adm, bdo, lao) cannot authenticate
UPDATE users
SET password_hash = NULL,
    is_active = FALSE
WHERE role IN ('collector', 'adm', 'bdo', 'lao');
