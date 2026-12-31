CREATE TABLE tb_example_note (
    id     BIGSERIAL PRIMARY KEY,
    note   TEXT NOT NULL,
    token  TEXT NOT NULL DEFAULT ''
);
