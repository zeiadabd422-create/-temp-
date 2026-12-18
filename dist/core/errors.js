"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PermissionError = exports.ValidationError = exports.AppError = void 0;
class AppError extends Error {
    code;
    userMessage;
    constructor(message, code = 'APP_ERROR', userMessage = 'Something went wrong. Please try again.', options) {
        super(message, options);
        this.code = code;
        this.userMessage = userMessage;
        this.name = new.target.name;
    }
}
exports.AppError = AppError;
class ValidationError extends AppError {
    constructor(message, userMessage = 'The provided information is invalid.') {
        super(message, 'VALIDATION_ERROR', userMessage);
    }
}
exports.ValidationError = ValidationError;
class PermissionError extends AppError {
    constructor(message = 'Permission denied.', userMessage = 'You do not have permission to do that.') {
        super(message, 'PERMISSION_ERROR', userMessage);
    }
}
exports.PermissionError = PermissionError;
