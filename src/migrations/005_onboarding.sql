-- Guia de primeiros passos: o progresso vem dos dados da conta; aqui só
-- guardamos se a empresa escondeu o guia.
ALTER TABLE organizations ADD COLUMN onboarding_dismissed_at timestamptz;
