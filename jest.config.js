module.exports = {
    preset: 'ts-jest',
    testEnvironment: 'node',
    clearMocks: true,
    verbose: true,
    moduleNameMapper: {
        '^src/(.*)$': '<rootDir>/src/$1',
        '^test/(.*)$': '<rootDir>/test/$1',
    },
    transform: {
        '^.+\\.[tj]s$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }],
    },
    testPathIgnorePatterns: ['/examples/'],
    coveragePathIgnorePatterns: ['dist'],
    coverageReporters: ['text', ['json', { file: 'integration-final.json' }]],
    coverageDirectory: './coverage/',
    // These thresholds are enforced — `test:coverage-check` runs and fails on
    // them, where it was previously the shell builtin `true`. They sit at the
    // floor the suite currently clears, not at an aspiration nothing measured;
    // raise them as coverage is added, never lower them to make a build pass.
    coverageThreshold: {
        global: {
            branches: 65,
            functions: 75,
            lines: 76,
            statements: 76,
        },
    },
};
