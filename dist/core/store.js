export class CloudStoreError extends Error {
    code;
    recordId;
    recordUrl;
    missing;
    localLocation;
    constructor(code, message, options) {
        super(message);
        this.name = "CloudStoreError";
        this.code = code;
        this.recordId = options?.recordId;
        this.recordUrl = options?.recordUrl;
        this.missing = options?.missing;
        this.localLocation = options?.localLocation;
    }
}
