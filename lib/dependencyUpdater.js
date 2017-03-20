var _ = require('lodash'),
    async = require('async'),
    util = require('util'),
    JSONPath = require('jsonpath-plus'),
    fs = require('fs');


function ReferenceNotMetError(message) {
    this.name = 'ReferenceNotMetError';
    this.message = message;
    this.stack = (new Error()).stack;
}
ReferenceNotMetError.prototype = new Error;

function evaluateCondition(value, condition){
    var result = true;
    if (condition.$and)
    {
        _.forEach(condition.$and, function(condition) {
            result = evaluateCondition(value, condition);
            return result;
        })
    }else if (condition.$or){
        _.forEach(condition.$or, function(condition){
            result = evaluateCondition(value, condition);
            // We don't need to continue further if the result is truthy
            if (result)
            {
                return false;
            }
        });
    }else if (_.has(condition, '$eq')){
        result = _.eq(value,condition.$eq);
    }else if (_.has(condition, '$ne')){
        result = value !== condition.$ne;
    }else if (_.has(condition, '$gt')){
        result = _.gt(value,condition.$gt);
    }else if (_.has(condition, '$gte')){
        result = _.gte(value,condition.$gte);
    }else if (_.has(condition, '$lt')){
        result = _.lt(value,condition.$lt);
    }else if (_.has(condition, '$lte')){
        result = _.lte(value,condition.$lte);
    } else {
        throw 'Condition type: ' + condition + ' is unknown';
    }
    return result;
}


function canUpdate(depModel, doc){
    var updateable = true;
    if (depModel.upsertOn)
    {
        _.forEach(depModel.upsertOn, function(condition, field){
            var result = JSONPath({json: doc, path: field});
            var value = result && result.length === 1 ? result[0] : null;
            updateable = evaluateCondition(value, condition);
        });
    }
    return updateable;
}

function canDelete(depModel, doc){
    var deleteable = false;
    if (depModel.deleteOn)
    {
        _.forEach(depModel.deleteOn, function(condition, field){
            var result = JSONPath({json: doc, path: field});
            var value = result && result.length === 1 ? result[0] : null;
            deleteable = evaluateCondition(value, condition);
        });
    }
    return deleteable;
}

function updateDependencies(instance, options, next) {
    if (next === undefined)
    {
        next = options;
        options = null;
    }
    options = options || {};

    var pkg = instance.Model.getPackage();
    var deps = pkg['dependencies'];
    if (!deps) {
        return next();
    }
    async.each(deps, function (dep, callback) {
        var depModelName = dep.model;
        var depModel = instance.Model.getModel(depModelName);
        if (!depModel)
        {
            return callback(util.format('Dependency model: %s, not found', depModelName));
        }

        instance.toJson(function(err, instanceDoc){
            if (err){
                return callback(err);
            }
            var refs = dep.$refs;
            async.each(refs, function (ref, refCallback) {
                var modelName = ref.model;
                // Set up the keys into a query
                var query = {};
                _.forEach(ref.keys, function (target, source) {
                    query[target] = instance.getValue(source);
                });
                var refModel = instance.Model.getModel(modelName);
                if (refModel) {
                    refModel.findOne(query, function (err, results) {
                        if (err) {
                            return refCallback(err);
                        }
                        if (results.length === 0){
                            // If the dependent record cannot be found, delete this record, if it exists
                            return refCallback(
                                new ReferenceNotMetError(util.format('Record of type: %s, not found for query: %s', modelName, JSON.stringify(query))));
                        }
                        if (results.length > 1) {
                            return refCallback(new ReferenceNotMetError('Too many candidates'));
                        }
                        if (results.length === 1) {
                            instanceDoc = _.extend({}, results[0], instanceDoc);
                        }
                        // Should we flag a missing record as bad?
                        refCallback();
                    });
                }


            }, function (err) {
                if (err){
                    var refError = null;
                    _.forEach(err, function(e){
                        if (err instanceof ReferenceNotMetError)
                        {
                            refError = err;
                            return false;
                        }
                    });
                    if (refError)
                    {
                        console.error('Deleting dependency record due to a reference not met error: ', refError.message);
                        return deleteRecord(depModel, instanceDoc, options, next);
                    }
                    return next(err);
                }
                // Resolve the bindings
                var bindings = dep.bindings;
                if (bindings)
                {
                    _.forEach(bindings, function(binding){
                        var source = binding.source;
                        var target = binding.target;
                        var value = instanceDoc[source];
                        if (value && target)
                        {
                            instanceDoc[target] = value;
                            delete instanceDoc[source];
                        }
                    })
                }
                if (canDelete(dep, instanceDoc)){
                    // Delete the dep record,
                    deleteRecord(depModel, instanceDoc, options, callback);
                }else if (canUpdate(dep, instanceDoc)){
                    depModel.upsert(instanceDoc, _.extend({}, options, {skipConversion : true}), callback);
                }else{
                    callback();
                }

            });
        });



    }, next);
}

var deleteRecord = function(depModel, instanceDoc, options, next){
    depModel.build(instanceDoc, _.extend({}, options, {skipConversion : true}), function(err, instance){
        if (err){
            return next(err);
        }

        instance.getPrimaryKeyQuery(function(err, query){
            if (err){
                return next(err);
            }
            depModel.delete(query, options, next);
        });
    });
}

module.exports = {
    updateDependencies: updateDependencies
}