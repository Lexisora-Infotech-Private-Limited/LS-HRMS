-- Back side of PAN and Aadhaar cards (the existing PAN / AADHAAR types hold the front side).
ALTER TYPE "PeopleDocType" ADD VALUE 'PAN_BACK';
ALTER TYPE "PeopleDocType" ADD VALUE 'AADHAAR_BACK';
