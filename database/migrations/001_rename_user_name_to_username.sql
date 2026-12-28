USE nms_db;

ALTER TABLE users
    CHANGE COLUMN name username VARCHAR(100) NOT NULL,
    ADD UNIQUE KEY uq_users_username (username);
