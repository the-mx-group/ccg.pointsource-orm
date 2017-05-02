var Model = require('./model'),
    path = require('path'),
    file = require('file'),
    _ = require('lodash'),
    util = require('util'),
    _databaseProvider,
    logger = require('winston');

logger.level = 'debug';

var USER_ALIAS = 'user';

function ORM(){
    this.options = {};
    this.models = {};
    this.overrides = null;
    var self = this;

    this.init = function(databaseProvider, scanDir, overrides, callback) {
        if (callback === undefined)
        {
            callback = aliases;
            aliases = null;
        }
        this.overrides = overrides || {};
        _databaseProvider = databaseProvider;
        this.scan(scanDir, callback);
    };

    this.scan = function(dir, callback){
        logger.debug('Scanning dir: ' + dir);
        file.walkSync(dir, function (dirPath, dirs, files) {
            files.forEach(function (name) {
                processFile(path.join(dirPath, name));
            });
        });
        callback();
    };

    var processFile = function(file, callback) {
        var module = require(file);
        if (module.name && module.schema && module.tableName)
        {
            createModel(module);
            logger.info('Registered model: ' + module.name);
        }
    };

    this.runWithConnection = function(runnable, next){
        _databaseProvider.runWithConnection(runnable, next);
    };

    var createModel = function(schema){
        // Check for overrides....
        var override = self.overrides[schema.name];
        if (override){
            _.merge(schema, override);
        }
        // Check the table name for a schema.  If there is a default schema defined,
        // and the table name does not include it, then add it
        var match = /^\$\{(.+)\}\.(.+)$/.exec(schema.tableName);
        if (match && match.length === 3)
        {
            var tableName = match[2];
            var alias = match[1];
            var aliasMap = self.options.aliases || {};
            var aliasValue = aliasMap[alias];

            if (!aliasValue)
            {
                if (alias === USER_ALIAS)
                {
                    if (_.isFunction(_databaseProvider.getConnectionInfo))
                    {
                        var connInfo = _databaseProvider.getConnectionInfo();
                        aliasValue = connInfo.user;

                    }
                }
            }
            if (aliasValue) {
                schema.tableName = util.format('%s.%s', aliasValue, tableName);
                console.log('Tab: ', schema.tableName);
            }

        }
        if (self.options.defaultSchema) {
            // Check to see if there is an alias
            if (schema.tableName.indexOf('.') === -1) {
                schema.tableName = util.format('%s.%s', self.options.defaultSchema, schema.tableName);
            }
        }
        var model = new Model(self , schema);
        self.models[schema.name] = model;
        return model;
    };

    this.getModel = function(name){
        return this.models[name];
    };

    this.getModelByTableName = function(tableName){
        return _.values(this.models).find(function(model){
                return model.getTableName().toLowerCase() === tableName.toLowerCase();
        });
    }
}

var INSTANCE = new ORM();

module.exports = INSTANCE;