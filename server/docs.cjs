const express = require('express')
const { getAbsoluteFSPath } = require('swagger-ui-dist')

const string = { type: 'string' }
const integer = { type: 'integer' }
const boolean = { type: 'boolean' }
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required })
const array = items => ({ type: 'array', items })
const json = (schema, example) => ({ 'application/json': { schema, ...(example ? { example } : {}) } })
const response = (description, schema) => ({ description, ...(schema ? { content: json(schema) } : {}) })
const message = object({ message: string })
const role = { ...string, enum: ['patient', 'admin'] }
const user = object({ username: string, name: string, role })
const account = object({ ...user.properties, active: boolean })
const statuses = ['submitted', 'invited', 'ineligible', 'withdrawn', 'invitation_cancelled']
const applicationStatus = { ...string, enum: statuses }
const studyFields = {
  title: string, studyType: string, summary: string, status: { ...string, enum: ['Recruiting', 'Completed'] },
  demo: boolean, topics: string, methods: string, findings: string, eligibility: string, visits: string,
  compensation: string, paperUrl: string,
}
const requiredStudyFields = ['title', 'summary', 'status', 'topics']
const { studyType: _studyType, ...publicStudyFields } = studyFields
const study = object({
  ...publicStudyFields, id: integer, study_type: string, version: integer, topics: array(string),
  methods: { ...string, nullable: true }, findings: { ...string, nullable: true }, paperUrl: { ...string, nullable: true },
  eligibility: { ...string, nullable: true }, visits: { ...string, nullable: true }, compensation: { ...string, nullable: true },
}, ['id', 'title', 'study_type', 'summary', 'status', 'demo', 'topics', 'version'])

const applicationFields = {
  studyId: integer, applicantName: string, applicantEmail: string, age: integer,
  diagnosis: { ...string, enum: ['Type 2 diabetes', 'Another condition', 'No diagnosis'] },
  history: string, medications: string,
}
const application = object({
  ...applicationFields, id: string, studyTitle: string, status: applicationStatus, submittedAt: string, updatedAt: string,
  applicantName: { ...string, nullable: true }, applicantEmail: { ...string, nullable: true },
  decisionNote: { ...string, nullable: true },
})
const login = { role: 'patient', username: 'patient_1', password: 'Patient123' }
const register = { name: 'Demo Volunteer', username: 'volunteer_demo', password: 'Volunteer123' }
const sampleApplication = {
  studyId: 2, applicantName: 'Demo Volunteer', applicantEmail: 'volunteer@example.com',
  age: 42, diagnosis: 'Type 2 diabetes', history: 'Fictional information for the classroom demonstration.',
}
const sampleStudy = {
  title: 'Demo activity study', status: 'Completed', demo: true, summary: 'Classroom example.',
  topics: 'activity, community', methods: 'Fictional study methods.', findings: 'Fictional study findings.',
}
const id = { name: 'id', in: 'path', required: true, schema: string }
const studyId = { ...id, schema: integer }
const username = { ...id, name: 'username' }

function operation(tag, summary, options = {}) {
  const { access, body, example, schema, code = 200, parameter, errors = [], description } = options
  return {
    tags: [tag],
    summary,
    ...(description ? { description } : {}),
    ...(access ? { security: [{ sessionCookie: [] }] } : {}),
    ...(parameter ? { parameters: [parameter] } : {}),
    ...(body ? { requestBody: { required: true, content: json(body, example) } } : {}),
    responses: {
      [code]: response(code === 201 ? 'Created' : code === 204 ? 'No content' : 'Success', schema),
      ...(access ? { 401: response('Sign in to continue', message), 403: response('Required role is missing', message) } : {}),
      ...Object.fromEntries(errors.map(status => [status, response({
        400: 'Invalid input', 401: 'Invalid credentials', 403: 'Action unavailable',
        404: 'Record not found', 409: 'Conflict', 410: 'Study was deleted',
      }[status], message)])),
    },
  }
}

const schema = {
  openapi: '3.0.3',
  info: {
    title: 'Community Biobank API',
    version: '1.0.0',
    description: 'Use fictional data. To try a route that requires login, run POST /session with a local demo account first. The browser sends the session cookie to this API. Admin routes require an admin session.',
  },
  servers: [{ url: '/api' }],
  components: { securitySchemes: { sessionCookie: { type: 'apiKey', in: 'cookie', name: 'biobank_session' } } },
  paths: {
    '/session': {
      get: operation('Accounts', 'Check the current session', { schema: object({ user: { ...user, nullable: true } }) }),
      post: operation('Accounts', 'Sign in', {
        body: object({ role, username: string, password: string }), example: login, schema: object({ user }), errors: [400, 401, 403],
      }),
      delete: operation('Accounts', 'Sign out', { body: object({}), example: {}, code: 204 }),
    },
    '/register': {
      post: operation('Accounts', 'Register a volunteer and sign in', {
        body: object({ name: string, username: string, password: string }), example: register,
        schema: object({ user }), code: 201, errors: [400, 409],
      }),
    },
    '/studies': { get: operation('Studies', 'List public studies', { schema: array(study) }) },
    '/applications': {
      get: operation('Applications', 'List your applications', { access: true, schema: object({ applications: array(application) }) }),
      post: operation('Applications', 'Apply for screening', {
        access: true, body: object(applicationFields, Object.keys(applicationFields).filter(key => key !== 'medications')),
        example: sampleApplication, schema: object({ application }), code: 201, errors: [400, 409],
      }),
    },
    '/applications/{id}/withdraw': {
      patch: operation('Applications', 'Withdraw your active application', {
        access: true, parameter: id, body: object({}), example: {}, schema: object({ application }), errors: [409],
      }),
    },
    '/admin/applications': {
      get: operation('Admin applications', 'List applications', { access: true, schema: object({ applications: array(application) }) }),
      delete: operation('Admin applications', 'Clear all demo applications', {
        access: true, body: object({ confirm: boolean }), example: { confirm: true }, schema: object({ count: integer }), errors: [400],
        description: 'Permanently deletes fictional applications and decisions from this database.',
      }),
    },
    '/admin/applications/{id}': {
      patch: operation('Admin applications', 'Record or revise a decision', {
        access: true, parameter: id,
        body: object({
          status: { ...string, enum: ['invited', 'ineligible', 'invitation_cancelled'] },
          expectedStatus: applicationStatus, note: { ...string, maxLength: 500 },
        }, ['status']),
        example: { status: 'invited', expectedStatus: 'submitted', note: 'Please contact the study team to arrange a screening visit.' },
        schema: object({ application }), errors: [400, 409],
      }),
    },
    '/admin/users': { get: operation('Admin users', 'List accounts', { access: true, schema: object({ users: array(account) }) }) },
    '/admin/users/{username}': {
      patch: operation('Admin users', 'Deactivate or reactivate a volunteer', {
        access: true, parameter: username, body: object({ active: boolean }), example: { active: false },
        schema: object({ user: account }), errors: [400, 404],
      }),
    },
    '/admin/studies': {
      post: operation('Studies', 'Publish a study as admin', {
        access: true, body: object({ ...studyFields, submissionId: { ...string, format: 'uuid' } }, [...requiredStudyFields, 'submissionId']),
        example: { ...sampleStudy, submissionId: 'ee420c85-0875-43ba-9e74-0129ccb5bb5d' },
        schema: object({ study }), code: 201, errors: [400, 410], description: 'Returns 200 for a repeated successful submission ID.',
      }),
    },
    '/admin/studies/{id}': {
      patch: operation('Studies', 'Edit a study as admin', {
        access: true, parameter: studyId, body: object({ ...studyFields, version: integer }, [...requiredStudyFields, 'version']),
        example: { ...sampleStudy, version: 1 }, schema: object({ study }), errors: [400, 404, 409],
      }),
      delete: operation('Studies', 'Remove a study from the public catalog as admin', {
        access: true, parameter: studyId, body: object({ confirm: boolean, version: integer }),
        example: { confirm: true, version: 1 }, code: 204, errors: [400, 409],
      }),
    },
  },
}

module.exports = function registerDocs(app) {
  app.use('/api/docs/assets', express.static(getAbsoluteFSPath(), { index: false }))
  app.get('/api/openapi.json', (_req, res) => res.json(schema))
  app.get('/api/docs', (_req, res) => res.type('html').send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Community Biobank API</title>
  <link rel="stylesheet" href="/api/docs/assets/swagger-ui.css">
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="/api/docs/assets/swagger-ui-bundle.js"></script>
  <script>SwaggerUIBundle({ url: '/api/openapi.json', dom_id: '#swagger-ui', validatorUrl: null });</script>
</body>
</html>`))
}
