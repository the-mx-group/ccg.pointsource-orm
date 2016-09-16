var Model = require('./model'),
    path = require('path'),
    file = require('file'),
    _ = require('lodash'),
    _databaseProvider,
    logger = require('winston');

function ORM(){

    this.models = {};

    var self = this;

    this.init = function(databaseProvider, scanDir, callback) {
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
            createModel(module.name,  module.schema, module.tableName);
            logger.info('Registered model: ' + module.name);
        }
    };

    this.runWithConnection = function(runnable, next){
        _databaseProvider.runWithConnection(runnable, next);
    };

    var createModel = function(name, schema, tableName){
        var model = new Model(self , name, schema, tableName);
        self.models[name] = model;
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