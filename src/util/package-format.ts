export const FORMAT_3_MESSAGE = 'package format 3 (skills with their versions, n8n 3.7+) is not supported yet';

/** Refuse a package whose layout this SDK would misread. Older test packages may leave the version out. */
export function checkPackageFormat(manifest: { packageFormatVersion?: unknown }) {
	const v = manifest.packageFormatVersion;
	if (v === undefined || v === '1' || v === '2') return;
	throw new Error(v === '3' ? FORMAT_3_MESSAGE : `package format ${JSON.stringify(v)} is not supported`);
}
