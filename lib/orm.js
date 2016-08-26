var Model = require('./model'),
    path = require('path'),
    file = require('file'),
    _ = require('lodash'),
    _databaseProvider,
    _logger;

function init(databaseProvider, scanDir, callback){
    _databaseProvider = databaseProvider;
    scan(scanDir, callback);
};

function scan(dir, callback) {
    file.walkSync(dir, function (dirPath, dirs, files) {
        files.forEach(function (name) {
            processFile(path.join(dirPath, name));
        });
    });
    callback();

}

function processFile(file, callback) {
    var module = require(file);
    if (module.name && module.schema && module.tableName)
    {
        createModel(module.name,  module.schema, module.tableName);
        _logger.debug('Registered model: ' + module.name);
    }
}

function runWithConnection(runnable, next){
    _databaseProvider.runWithConnection(runnable, next);
}

var models = {};
function createModel(name, schema, tableName){
    var model = new Model({models : models} , name, schema, tableName);
    models[name] = model;
    return model;
};

function getModel(name){
    return models[name];
}

module.exports = {
    init : init,
    createModel : createModel,
    models : models,
    getModel : getModel,
    runWithConnection : runWithConnection,
    scan : scan
};