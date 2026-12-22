-- A copy of a copy used to point at the copy it was made from; hiding and files are looked up from the original.
-- Each statement moves such rows one step up; three steps cover copies of copies of copies.
UPDATE photos SET copied_from = (SELECT s.copied_from FROM photos s WHERE s.id = photos.copied_from) WHERE copied_from IN (SELECT id FROM photos WHERE copied_from IS NOT NULL);--> statement-breakpoint
UPDATE photos SET copied_from = (SELECT s.copied_from FROM photos s WHERE s.id = photos.copied_from) WHERE copied_from IN (SELECT id FROM photos WHERE copied_from IS NOT NULL);--> statement-breakpoint
UPDATE photos SET copied_from = (SELECT s.copied_from FROM photos s WHERE s.id = photos.copied_from) WHERE copied_from IN (SELECT id FROM photos WHERE copied_from IS NOT NULL);
