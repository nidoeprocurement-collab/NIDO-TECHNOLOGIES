-- Seed missing document_sequences keys used by return management & credit notes
-- (request_item_return uses 'RET', receive_and_inspect_return uses 'RRC' and 'CN').
INSERT INTO public.document_sequences (seq_key, prefix, next_value, pad_length, include_year, description)
VALUES
  ('RET', 'RET-', 1, 5, false, 'Return request number'),
  ('RRC', 'RRC-', 1, 5, false, 'Return receipt / inspection number'),
  ('CN',  'CN-',  1, 5, true,  'Credit note number')
ON CONFLICT (seq_key) DO NOTHING;
