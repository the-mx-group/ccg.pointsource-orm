var winston = require('winston');

winston.level = 'error';

module.exports = require('./lib/orm');
module.exports.FIELD_TYPES = require('./lib/ormConstants').FIELD_TYPES;
module.exports.RELATIONSHIPS = require('./lib/ormConstants').RELATIONSHIPS;
module.exports.instance = require('./lib/instance');
module.exports.ExpressionEngine = require('./lib/expressionEngine');
module.exports.ValueConverters = require('./lib/valueConverters');
