-- Ensure Vendor business code sequence uses 5-digit zero padding (VND-00001)
UPDATE public.document_sequences
SET
  pad_length = 5,
  description = 'Vendor business code (VND-NNNNN)',
  next_value = CASE
    WHEN next_value >= 1001 AND NOT EXISTS (
      SELECT 1 FROM public.vendors WHERE vendor_code ~ '^VND-[0-9]{5}$'
    ) THEN 1
    ELSE next_value
  END
WHERE seq_key = 'VND';
